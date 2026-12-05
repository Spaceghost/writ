"""Disposable native acceptance fixture; independent SigV4 and CAS oracle.

Never a production remote or alternate Writ policy engine. The test owns its
temporary TLS certificate, bucket bytes, credentials and failure barriers.
"""
import argparse
import hashlib
import hmac
import http.server
import json
import os
import re
import ssl
import tempfile
import threading
import time
from pathlib import Path

ACCESS = "writ-native-fixture"
SECRET = "public-disposable-fixture-secret"
PREFIX = "/writ-test/writ/"
CHUNK = 64 * 1024
MAXIMUM_MANIFEST = 4 * 1024 * 1024
MAXIMUM_OBJECT = 1024 * 1024 * 1024
EMPTY_HASH = hashlib.sha256(b"").hexdigest()


def file_sha256(source):
    digest = hashlib.sha256()
    while block := source.read(CHUNK):
        digest.update(block)
    return digest.hexdigest()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    directory = args.directory
    objects = directory / "objects"
    objects.mkdir()
    lock = threading.Lock()
    verified = 0

    class Handler(http.server.BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *args):
            pass  # No Authorization/header material is written to diagnostics.

        def reply(self, status, body=b"", etag=None):
            self.send_response(status)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Connection", "close")
            if etag:
                self.send_header("ETag", etag)
            self.end_headers()
            self.wfile.write(body)

        def barrier(self, name):
            source = directory / name
            try:
                source.rename(directory / (name + ".claimed"))
            except FileNotFoundError:
                return
            (directory / (name + ".blocked")).write_text("blocked")
            deadline = time.monotonic() + 25
            while not (directory / (name + ".release")).exists():
                if time.monotonic() >= deadline:
                    raise TimeoutError("fixture barrier timed out")
                time.sleep(.02)

        def length(self, maximum):
            headers = self.headers.get_all("Content-Length", [])
            if self.headers.get("Transfer-Encoding") or len(headers) > 1:
                raise ValueError("ambiguous request length")
            if not headers and self.command == "GET":
                return 0
            if not headers:
                raise ValueError("missing request length")
            field = headers[0]
            if not re.fullmatch(r"0|[1-9][0-9]{0,9}", field):
                raise ValueError("invalid request length")
            size = int(field)
            if size > maximum or (self.command == "GET" and size):
                raise OverflowError("request exceeds fixture bound")
            return size

        def authenticated(self, payload):
            auth = re.fullmatch(r"AWS4-HMAC-SHA256 Credential=([^/]+)/([^,]+), SignedHeaders=([^,]+), Signature=([0-9a-f]{64})", self.headers.get("Authorization", ""))
            if not auth or auth[1] != ACCESS or not re.fullmatch(r"[0-9a-f]{64}", payload):
                return None
            names = auth[3].split(";")
            required = {"host", "x-amz-date", "x-amz-content-sha256"}
            if names != sorted(set(names)) or not required.issubset(names):
                return None
            if any(len(self.headers.get_all(name, [])) != 1 for name in names):
                return None
            headers = "".join(name + ":" + self.headers[name].strip() + "\n" for name in names)
            date = self.headers["x-amz-date"]
            scope = date[:8] + "/auto/s3/aws4_request"
            canonical = self.command + "\n" + self.path + "\n\n" + headers + "\n" + auth[3] + "\n" + payload
            to_sign = "AWS4-HMAC-SHA256\n" + date + "\n" + scope + "\n" + hashlib.sha256(canonical.encode()).hexdigest()
            key = ("AWS4" + SECRET).encode()
            for part in (date[:8], "auto", "s3", "aws4_request"):
                key = hmac.digest(key, part.encode(), "sha256")
            expected = hmac.new(key, to_sign.encode(), "sha256").hexdigest()
            return names if auth[2] == scope and hmac.compare_digest(auth[4], expected) else None

        def stage(self, path, size):
            digest = hashlib.sha256()
            self.connection.settimeout(25)
            with path.open("xb") as staging:
                while size:
                    block = self.rfile.read(min(size, CHUNK))
                    if not block:
                        return None
                    digest.update(block)
                    staging.write(block)
                    size -= len(block)
            return digest.hexdigest()

        def download(self, target, is_manifest):
            if not target.exists():
                return self.reply(404)
            with target.open("rb") as source:
                etag = '"' + file_sha256(source) + '"'
                if self.headers.get("If-None-Match") == etag:
                    return self.reply(304, etag=etag)
                source.seek(0)
                size = os.fstat(source.fileno()).st_size
                corrupt = not is_manifest and (directory / "corrupt").exists()
                if corrupt and not size:
                    return self.reply(200, b"x", etag)
                self.send_response(200)
                self.send_header("Content-Length", str(size))
                self.send_header("Connection", "close")
                self.send_header("ETag", etag)
                self.end_headers()
                while block := source.read(CHUNK):
                    if corrupt:
                        block = bytes([block[0] ^ 1]) + block[1:]
                        corrupt = False
                    self.wfile.write(block)

        def publish(self, target, stage, is_manifest, names, payload):
            if is_manifest and (directory / "fail-write").exists():
                return self.reply(503)
            if "if-none-match" not in names and "if-match" not in names:
                return self.reply(428)
            if self.headers.get("If-None-Match") == "*" and target.exists():
                return self.reply(412)
            expected = self.headers.get("If-Match")
            if expected:
                etag = None
                if target.exists():
                    with target.open("rb") as observed:
                        etag = '"' + file_sha256(observed) + '"'
                if expected != etag:
                    (directory / "cas-rejected").write_text("412")
                    return self.reply(412)
            if not is_manifest and self.path != PREFIX + "objects/" + payload:
                return self.reply(400)
            stage.replace(target)
            return self.reply(200, etag='"' + payload + '"')

        def accepted(self):
            nonlocal verified
            verified += 1
            (directory / "verified.txt").write_text(str(verified))

        def request(self):
            # Each request gets a fresh connection. Do not parse an unread
            # rejected body as a request or let a broken reader hold the lock.
            self.close_connection = True
            if not self.path.startswith(PREFIX) or "?" in self.path:
                return self.reply(400)
            is_manifest = self.path == PREFIX + "manifest.writ"
            try:
                size = self.length(MAXIMUM_MANIFEST if is_manifest else MAXIMUM_OBJECT)
            except ValueError:
                return self.reply(400)
            except OverflowError:
                return self.reply(413)
            payload = self.headers.get("x-amz-content-sha256", "")
            names = self.authenticated(payload)
            if names is None or (self.command == "GET" and payload != EMPTY_HASH):
                return self.reply(403)
            target = objects / hashlib.sha256(self.path.encode()).hexdigest()
            self.connection.settimeout(25)
            if self.command == "GET":
                if not is_manifest:
                    self.barrier("hold-get")
                with lock:
                    self.accepted()
                    return self.download(target, is_manifest)
            with tempfile.TemporaryDirectory(dir=directory) as temporary:
                stage = Path(temporary) / "upload"
                if self.stage(stage, size) != payload:
                    return self.reply(403)
                if is_manifest:
                    self.barrier("hold-put")
                with lock:
                    self.accepted()
                    return self.publish(target, stage, is_manifest, names, payload)

        do_GET = request
        do_PUT = request

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(directory / "certificate.pem", directory / "private.pem")
    server.socket = context.wrap_socket(server.socket, server_side=True)
    (directory / "ready.json").write_text(json.dumps({"endpoint": f"https://localhost:{server.server_port}"}))
    server.serve_forever()


if __name__ == "__main__":
    main()
