#!/usr/bin/env python3
"""Build a private Linux x64 Exchange pilot from pinned inputs outside the source tree."""
import argparse
import gzip
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
NAME = "writ-exchange-linux-x64"
NODE = json.loads((HERE.parent / "linux/public-sync/release/toolchains.json").read_text())["node"]
EXCHANGE = (
    "cli.mjs", "portable.mjs", "server.mjs", "store.mjs", "drive.mjs", "payments.mjs", "devices.mjs",
    "receipts.mjs", "signatures.mjs", "snapshots.mjs", "source.mjs", "ui/app.js", "ui/checkout.js", "ui/reading.mjs",
    "ui/index.html", "ui/style.css", "ui/writ.svg",
)
LAUNCHER = """#!/bin/sh
set -eu
umask 077
base=$(CDPATH= cd -P -- "$(dirname -- "$0")" && pwd -P)
(cd "$base" && sha256sum --strict --quiet -c SHA256SUMS)
unset NODE_OPTIONS NODE_PATH
case "${1-}" in
  --source)
    shift
    exec "$base/node" "$base/contrib/native-hosts/exchange/source.mjs" "$@"
    ;;
  *) exec "$base/node" "$base/contrib/native-hosts/exchange/portable.mjs" "$@" ;;
esac
"""


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def run(*args):
    return subprocess.check_output(args, cwd=ROOT, text=True, timeout=180,
                                   env=dict(os.environ, BEND_NO_TELEMETRY="1")).strip()


def install_node(path, app):
    if digest(path) != NODE["sha256"]:
        raise ValueError("Expected the pinned Node archive from " + NODE["url"])
    # Extract just two regular files from the verified release.
    names = {"bin/node": "node", "LICENSE": "NODE-LICENSE.txt"}
    with tarfile.open(path, mode="r:xz") as archive:
        for member in archive:
            suffix = member.name.removeprefix(f"node-v{NODE['version']}-linux-x64/")
            if suffix in names and member.isreg():
                with archive.extractfile(member) as src, (app / names[suffix]).open("xb") as dest:
                    shutil.copyfileobj(src, dest)
    (app / "node").chmod(0o755)
    if not (app / "NODE-LICENSE.txt").is_file() or run(app / "node", "--version") != "v" + NODE["version"]:
        raise ValueError("Missing the pinned Linux runtime or license")


def bundle(app, output):
    # A sorted, constant-metadata archive with no absolute build paths.
    with output.open("xb") as target, gzip.GzipFile(fileobj=target, filename="", mode="wb", mtime=0) as data:
        with tarfile.open(fileobj=data, mode="w", format=tarfile.GNU_FORMAT) as archive:
            for entry in [app, *sorted(app.rglob("*"))]:
                item = archive.gettarinfo(str(entry), str(entry.relative_to(app.parent)))
                item.mtime = item.uid = item.gid = 0
                item.uname = item.gname = ""
                if item.isdir():
                    item.mode = 0o755
                    archive.addfile(item)
                elif item.isreg():
                    item.mode = 0o755 if item.name in (NAME + "/node", NAME + "/writ-exchange") else 0o644
                    with entry.open("rb") as source:
                        archive.addfile(item, source)
                else:
                    raise ValueError("Unexpected entry in the application")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True, help="New directory outside this repository")
    parser.add_argument("--node-archive", type=Path, required=True, help=NODE["url"])
    parser.add_argument("--bend", default="bend")
    args = parser.parse_args()
    output = args.output.resolve()
    if output.is_relative_to(ROOT) or output.exists():
        parser.error("Choose a new build directory outside the source tree")
    if run(args.bend, "version") != "bend 2.0.39":
        parser.error("Build with verified Bend 2.0.39")
    output.mkdir(parents=True, mode=0o700)
    app = output / NAME
    app.mkdir()
    install_node(args.node_archive, app)
    for source in [*(HERE / name for name in EXCHANGE), HERE.parent / "drive/policy.mjs",
                   HERE.parent / "drive/s3.mjs"]:
        target = app / source.relative_to(ROOT)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
    (app / "generated").mkdir()
    run(sys.executable, HERE / "crypto-tools/Build.py", app / "generated/evm.mjs")
    run(args.bend, "writfs/exchange/Exchange.bend", "-o", app / "generated/exchange.mjs")
    run(args.bend, "examples/exchange/Samples.bend", "-o", app / "generated/samples.mjs")
    (app / "writ-exchange").write_text(LAUNCHER)
    (app / "writ-exchange").chmod(0o755)
    shutil.copyfile(HERE / "Quickstart.txt", app / "README.txt")
    info = {"profile": "local-public-samples", "node": NODE, "bend": "2.0.39",
            "policySha256": digest(app / "generated/exchange.mjs"),
            "evmSha256": digest(app / "generated/evm.mjs")}
    (app / "BUILD-INFO.json").write_text(json.dumps(info, indent=2, sort_keys=True) + "\n")
    checks = [f"{digest(file)}  {file.relative_to(app)}\n" for file in sorted(app.rglob("*")) if file.is_file()]
    (app / "SHA256SUMS").write_text("".join(checks))
    archive = output / (NAME + ".tar.gz")
    bundle(app, archive)
    result = f"{digest(archive)}  {archive.name}"
    (output / "SHA256SUMS").write_text(result + "\n")
    print(result)


if __name__ == "__main__":
    main()
