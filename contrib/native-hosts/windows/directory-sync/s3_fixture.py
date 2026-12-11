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
import shutil
import uuid
import xml.etree.ElementTree as ET
from urllib.parse import parse_qsl, quote, urlsplit
import tempfile
import threading
import time
from pathlib import Path

ACCESS = "writ-native-fixture"
SECRET = "public-disposable-fixture-secret"
PREFIX = "/writ-test/writ/"
CHUNK = 64 * 1024
MAXIMUM_COMPLETION_XML = 4 * 1024 * 1024
MAXIMUM_PART = 5 << 30
MAXIMUM_PARTS = 10000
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
    uploads = {}
    edits = {}
    simultaneous = threading.Barrier(8, timeout=15)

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
            if not headers and self.command in ("GET", "HEAD", "DELETE", "POST"):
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
            canonical = self.command + "\n" + self.resource + "\n" + self.query + "\n" + headers + "\n" + auth[3] + "\n" + payload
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

        def download(self, target, is_content):
            is_page = self.resource.startswith(PREFIX + "catalog/")
            is_edit = self.resource.startswith(PREFIX + "edits/")
            if (not target.exists() or is_page and (directory / "missing-page").exists() or
                    is_edit and (directory / "missing-edit").exists()):
                return self.reply(404)
            with target.open("rb") as source:
                etag = '"' + file_sha256(source) + '"'
                if self.headers.get("If-None-Match") == etag:
                    return self.reply(304, etag=etag)
                source.seek(0)
                size = os.fstat(source.fileno()).st_size
                corrupt = ((is_content and (directory / "corrupt").exists()) or
                           (is_page and (directory / "corrupt-page").exists()) or
                           (is_edit and (directory / "corrupt-edit").exists()))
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

        def precondition(self, target, is_manifest, names):
            if (is_manifest or self.resource.startswith(PREFIX + "edits/")) and (directory / "fail-write").exists():
                return 503
            if ("if-none-match" in names) == ("if-match" in names):
                return 428
            if "if-none-match" in names and self.headers.get("If-None-Match") == "*":
                return 412 if target.exists() else 200
            if is_manifest and "if-match" in names and target.exists():
                with target.open("rb") as observed:
                    if self.headers["If-Match"] == '"' + file_sha256(observed) + '"':
                        return 200
            if is_manifest and "if-match" in names:
                (directory / "cas-rejected").write_text("412")
                return 412
            return 428

        def publish(self, target, stage, is_manifest, names, payload):
            status = self.precondition(target, is_manifest, names)
            if status != 200:
                if status == 412 and self.resource.startswith(PREFIX + "edits/"):
                    (directory / "cas-rejected").write_text("412")
                return self.reply(status)
            is_edit = self.resource.startswith(PREFIX + "edits/")
            if not is_manifest and not is_edit and self.resource.rsplit("/", 1)[1] != payload:
                return self.reply(400)
            if is_manifest and (directory / "fail-reopen").exists() and stage.read_bytes().startswith(b"WRITDIR5O"):
                return self.reply(503)
            stage.replace(target)
            if is_edit:
                edits[self.resource.removeprefix("/writ-test/")] = '"' + payload + '"'
                if (directory / "omit-edit-etag").exists():
                    return self.reply(200)
            if is_manifest and (directory / "omit-head-etag").exists():
                return self.reply(200)
            return self.reply(200, etag='"' + payload + '"')

        def trace_metadata(self, size):
            trace = directory / "metadata-trace"
            if trace.exists():
                with trace.open("a") as out:
                    print(self.command, self.resource[len(PREFIX):], size, file=out)

        def accepted(self):
            nonlocal verified
            verified += 1
            (directory / "verified.txt").write_text(str(verified))

        def multipart(self, fields, target, stage, is_manifest, names, payload):
            if self.command == "POST" and fields == {"uploads": ""}:
                if stage.stat().st_size:
                    return self.reply(400)
                token = uuid.uuid4().hex + "+/="
                folder = Path(tempfile.mkdtemp(dir=directory))
                uploads[token] = (self.resource, folder)
                return self.reply(200, f"<InitiateMultipartUploadResult><UploadId>{token}</UploadId></InitiateMultipartUploadResult>".encode())
            token = fields.get("uploadId", "")
            session = uploads.get(token)
            if not session or session[0] != self.resource:
                return self.reply(404)
            folder = session[1]
            if self.command == "PUT" and set(fields) == {"partNumber", "uploadId"}:
                number = fields["partNumber"]
                if not number.isascii() or not number.isdecimal() or not 1 <= int(number) <= MAXIMUM_PARTS:
                    return self.reply(400)
                stage.replace(folder / str(int(number)))
                return self.reply(200, etag=f'"{payload}"')
            if set(fields) != {"uploadId"}:
                return self.reply(400)
            if self.command == "DELETE":
                shutil.rmtree(folder)
                del uploads[token]
                (directory / "aborted").touch()
                return self.reply(204)
            if self.command != "POST":
                return self.reply(405)
            status = self.precondition(target, is_manifest, names)
            if status != 200:
                return self.reply(status)
            if (directory / "fail-complete").exists():
                return self.reply(200, b" \n<?xml version=\"1.0\"?><Error><Code>InternalError</Code></Error>")
            whole = hashlib.sha256()
            try:
                parts = ET.parse(stage).getroot()
                if parts.tag != "CompleteMultipartUpload" or not 1 <= len(parts) <= MAXIMUM_PARTS:
                    raise ValueError("invalid completion")
                assembled = stage.with_name("assembled")
                with assembled.open("xb") as output:
                    for number, part in enumerate(parts, 1):
                        if part.tag != "Part" or part.findtext("PartNumber") != str(number):
                            raise ValueError("unordered completion")
                        saved = folder / str(number)
                        if number != len(parts) and saved.stat().st_size < 5 << 20:
                            raise ValueError("short non-final part")
                        digest = hashlib.sha256()
                        with saved.open("rb") as source:
                            while block := source.read(CHUNK):
                                digest.update(block)
                                whole.update(block)
                                output.write(block)
                        if part.findtext("ETag") != f'"{digest.hexdigest()}"':
                            raise ValueError("part ETag mismatch")
                if not is_manifest and self.resource != PREFIX + "objects/" + whole.hexdigest():
                    raise ValueError("assembled digest mismatch")
            except (ET.ParseError, ValueError, FileNotFoundError):
                return self.reply(400)
            assembled.replace(target)
            shutil.rmtree(folder)
            del uploads[token]
            (directory / "completed-parts").write_text(str(len(parts)))
            return self.reply(200, f'<CompleteMultipartUploadResult><ETag>"{whole.hexdigest()}"</ETag></CompleteMultipartUploadResult>'.encode())

        def list_edits(self, fields):
            if (directory / "deny-list").exists():
                return self.reply(403)
            if (fields.get("list-type") != "2" or fields.get("encoding-type") != "url" or
                    not re.fullmatch(r"writ/edits/[A-Za-z0-9_-]{22}/", fields.get("prefix", "")) or
                    set(fields) - {"list-type", "prefix", "encoding-type", "continuation-token"}):
                return self.reply(400)
            token = fields.get("continuation-token", "")
            if token and not (token.startswith("cursor+/") and token.endswith("=")):
                return self.reply(400)
            keys = sorted(k for k in edits if k.startswith(fields["prefix"]) and k > token[8:-1])
            for name in ("hide-listed", "skip-listed-once"):
                flag = directory / name
                if flag.exists():
                    absent = fields["prefix"] + flag.read_text()
                    keys = [key for key in keys if key != absent]
                    if name == "skip-listed-once":
                        flag.unlink()
            # Small pages exercise signed continuation requests in ordinary smoke runs.
            page = keys[:3]
            root = ET.Element("ListBucketResult", xmlns="http://s3.amazonaws.com/doc/2006-03-01/")
            ET.SubElement(root, "IsTruncated").text = str(len(page) < len(keys)).lower()
            for key in reversed(page) if (directory / "reverse-page").exists() else page:
                entry = ET.SubElement(root, "Contents")
                ET.SubElement(entry, "Key").text = quote(key, safe="")
                ET.SubElement(entry, "ETag").text = edits[key]
            if len(page) < len(keys):
                ET.SubElement(root, "NextContinuationToken").text = "cursor+/" + page[-1] + "="
            return self.reply(200, ET.tostring(root))

        def request(self):
            # Each request gets a fresh connection. Do not parse an unread
            # rejected body as a request or let a broken reader hold the lock.
            self.close_connection = True
            url = urlsplit(self.path)
            self.resource = url.path
            pairs = parse_qsl(url.query, keep_blank_values=True)
            fields = dict(pairs)
            self.query = "&".join(f"{quote(k, safe='')}={quote(v, safe='')}" for k, v in sorted(pairs))
            is_list = self.resource == "/writ-test/" and self.command == "GET"
            if len(fields) != len(pairs) or not (is_list or self.resource.startswith(PREFIX)):
                return self.reply(400)
            is_manifest = self.resource == PREFIX + "manifest.writ"
            is_content = self.resource.startswith(PREFIX + "objects/")
            is_page = self.resource.startswith(PREFIX + "catalog/")
            is_edit = bool(re.fullmatch(PREFIX + r"edits/[A-Za-z0-9_-]{22}/[A-Za-z0-9_-]{43}", self.resource))
            if not (is_manifest or is_list or is_edit or re.fullmatch(PREFIX + r"(?:catalog|objects)/[0-9a-f]{64}", self.resource)):
                return self.reply(400)
            try:
                size = self.length(MAXIMUM_COMPLETION_XML if self.command == "POST" else MAXIMUM_PART)
            except ValueError:
                return self.reply(400)
            except OverflowError:
                return self.reply(413)
            payload = self.headers.get("x-amz-content-sha256", "")
            names = self.authenticated(payload)
            if names is None or (self.command in ("GET", "HEAD") and payload != EMPTY_HASH):
                return self.reply(403)
            target = objects / hashlib.sha256(self.resource.encode()).hexdigest()
            self.connection.settimeout(25)
            if is_list:
                with lock:
                    self.accepted()
                    return self.list_edits(fields)
            if self.command == "HEAD":
                if not is_manifest or fields or "if-match" not in names:
                    return self.reply(400)
                with lock:
                    self.accepted()
                    self.trace_metadata(0)
                    if not target.exists():
                        return self.reply(404)
                    with target.open("rb") as source:
                        tag = '"' + file_sha256(source) + '"'
                    return self.reply(200 if self.headers["If-Match"] == tag else 412, etag=tag)
            if self.command == "GET":
                if fields:
                    return self.reply(400)
                if is_content:
                    self.barrier("hold-get")
                with lock:
                    self.accepted()
                    if is_page or is_manifest or is_edit:
                        self.trace_metadata(target.stat().st_size if target.exists() else 0)
                    return self.download(target, is_content)
            with tempfile.TemporaryDirectory(dir=directory) as temporary:
                stage = Path(temporary) / "upload"
                if self.stage(stage, size) != payload:
                    return self.reply(403)
                if is_edit:
                    self.barrier("hold-append")
                    if (directory / "eight-writers").exists():
                        try:
                            simultaneous.wait()
                        except threading.BrokenBarrierError:
                            return self.reply(503)
                if is_edit or is_manifest and (not fields or self.command == "POST" and "uploadId" in fields):
                    self.barrier("hold-put")
                with lock:
                    self.accepted()
                    if is_page and fields:
                        return self.reply(400)
                    if is_page or is_manifest or is_edit:
                        self.trace_metadata(size)
                    if is_edit and fields:
                        return self.reply(400)
                    if fields:
                        return self.multipart(fields, target, stage, is_manifest, names, payload)
                    if self.command != "PUT":
                        return self.reply(405)
                    return self.publish(target, stage, is_manifest, names, payload)

        do_HEAD = request
        do_GET = request
        do_PUT = request
        do_POST = request
        do_DELETE = request

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(directory / "certificate.pem", directory / "private.pem")
    server.socket = context.wrap_socket(server.socket, server_side=True)
    (directory / "ready.json").write_text(json.dumps({"endpoint": f"https://localhost:{server.server_port}"}))
    server.serve_forever()


if __name__ == "__main__":
    main()
