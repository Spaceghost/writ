#!/usr/bin/env python3
"""Run the Exchange acceptance probes in a fresh, private build directory."""
import argparse
import filecmp
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile

HERE = Path(__file__).resolve().parent
DRIVE = HERE.parent / "drive"
ROOT = HERE.parents[2]
NAME = "writ-exchange-linux-x64"


def verify_output(path, marker=None, count=None, tap=None):
    """A successful command with a missing suite or skipped cases is incomplete."""
    lines = path.read_text().splitlines()
    if marker and (not lines or lines[-1] != marker or lines.count(marker) != 1):
        raise ValueError("Unexpected success marker in " + str(path))
    if count is not None and (sum(line.startswith(("PASS:", "PASS ")) for line in lines) != count
                              or any(line.startswith("FAIL") for line in lines)):
        raise ValueError("Unexpected check count in " + str(path))
    if tap is not None:
        required = (f"1..{tap}", f"# tests {tap}", f"# pass {tap}",
                    "# fail 0", "# skipped 0", "# cancelled 0", "# todo 0")
        if (any(lines.count(line) != 1 for line in required)
                or sum(line.startswith("ok ") for line in lines) != tap
                or any(line.startswith("not ok ") for line in lines)):
            raise ValueError("Incomplete TAP results in " + str(path))


def main(args):
    out = args.output.resolve()
    if out.exists() or out.is_relative_to(ROOT):
        raise ValueError("Use a new output directory outside Writ")
    os.umask(0o077)
    out.mkdir(mode=0o700, parents=True)
    logs, tmp = out / "logs", out / "tmp"
    logs.mkdir()
    tmp.mkdir()
    policy, samples, evm = out / "exchange.mjs", out / "samples.mjs", out / "evm.mjs"
    env = dict(os.environ, BEND_NO_TELEMETRY="1", TMPDIR=str(tmp),
               WRIT_EXCHANGE_POLICY=str(policy), WRIT_EXCHANGE_SAMPLES=str(samples),
               WRIT_EXCHANGE_EVM=str(evm), WRIT_EXCHANGE_COMPAT=str(out / "compat"))
    if args.offline:
        env["npm_config_offline"] = "true"
    bend, node = args.bend, "node"

    def run(label, *cmd, cwd=ROOT, timeout=600, marker=None, count=None, tap=None):
        path = logs / (label + ".log")
        print("Running", label, "in", path, flush=True)
        with path.open("xb") as stream:
            subprocess.run(cmd, cwd=cwd, env=env, check=True, timeout=timeout,
                           stdin=subprocess.DEVNULL, stdout=stream, stderr=subprocess.STDOUT)
        verify_output(path, marker, count, tap)
        return path

    def compare(a, b):
        if not filecmp.cmp(a, b, shallow=False):
            raise ValueError(f"Different outputs in {a} and {b}")

    def dependencies(source, name):
        work = out / name
        work.mkdir()
        for file in ("package.json", "package-lock.json"):
            shutil.copyfile(source / file, work / file)
        run(name + "-install", "npm", "ci", "--ignore-scripts", "--no-fund", "--no-audit", cwd=work)

    run("bend-version", bend, "version", marker="bend 2.0.39")
    run("npm-version", "npm", "--version")
    run("monitor", bend, "writfs/exchange/Exchange.bend", "-o", policy)
    run("samples", bend, "examples/exchange/Samples.bend", "-o", samples)
    run("codec", sys.executable, HERE / "crypto-tools/Build.py", evm)
    dependencies(HERE / "compat-tools", "compat")

    if args.node_archive:
        for name in ("first", "second"):
            run(name, sys.executable, HERE / "Package.py", "--output", out / name, "--bend", bend,
                "--node-archive", args.node_archive.resolve())
        archive = NAME + ".tar.gz"
        compare(out / "first" / archive, out / "second" / archive)
        run("checksums", "sha256sum", "--strict", "-c", "SHA256SUMS", cwd=out / "first")
        app = out / "extracted" / NAME
        with tarfile.open(out / "first" / archive, "r:gz") as release:
            release.extractall(app.parent, filter="data")
        for file in (policy, samples, evm):
            compare(file, app / "generated" / file.name)
        node = app / "node"
        run("package", node, HERE / "PackageTests.mjs", app, marker="ALL PACKAGED EXCHANGE CHECKS PASSED", count=14)

    run("node-version", node, "--version")
    for name, path, count, marker in [
        ("monitor-tests", "writfs/exchange/Tests.bend", 122, "ALL EXCHANGE TESTS PASSED"),
        ("capacity", "writfs/exchange/CapacityTests.bend", 5, "ALL EXCHANGE CAPACITY TESTS PASSED"),
        ("example", "examples/exchange/Trade.bend", 10, "PASS Mara received exactly those payments: 1020"),
    ]:
        expected = run(name, bend, path, count=count, marker=marker)
        if args.native:
            binary = out / name
            run(name + "-compile", bend, path, "-o", binary, timeout=1800)
            actual = run(name + "-cpu", binary, "+RTS", "--threads", "4", "--gpu", "off")
            compare(expected, actual)
    proof = "writfs/exchange/PROOF.bend"
    run("proof", bend, proof, marker="Use --verdict for mathematical validity.")
    if args.verdict:
        run("kernel", bend, proof, "--verdict", marker="ALL PROOFS CHECK", timeout=1800)

    for probe, count in (("TransportTests", 21), ("PaymentTests", 5)):
        run(probe, node, "--test", "--test-reporter=tap", HERE / (probe + ".mjs"), tap=count)
    if args.browser:
        dependencies(DRIVE / "browser-tools", "browser")
        env["WRIT_PW"] = str(out / "browser/node_modules/playwright/index.mjs")
        run("openssl-version", "openssl", "version")
        for engine in args.browser:
            env["WRIT_ENGINE"] = engine
            run(engine + "-BrowserSmoke", node, HERE / "BrowserSmoke.mjs",
                marker="ALL EXCHANGE BROWSER CHECKS PASSED", count=56)
            run(engine + "-BrowserPayments", node, HERE / "BrowserPayments.mjs",
                marker="ALL EXCHANGE BROWSER PAYMENT CHECKS PASSED", count=11)
            run(engine + "-DeviceTests", node, "--test", "--test-reporter=tap", HERE / "DeviceTests.mjs", tap=3)
            if args.node_archive:
                run(engine + "-pilot", node, HERE / "PilotSmoke.mjs", app,
                    marker="ALL PACKAGED PILOT CHECKS PASSED", count=6)
                run(engine + "-field", node, HERE / "FieldSmoke.mjs", app,
                    marker="ALL EMPTY MARKET CHECKS PASSED", count=4)
    if args.s3_archive:
        fixture = out / "s3-app"
        directory = fixture / "drive"
        directory.mkdir(parents=True)
        shutil.copy2(node, fixture / "node")
        for file in DRIVE.glob("*.mjs"):
            shutil.copyfile(file, directory / file.name)
        shutil.copytree(DRIVE / "ui", directory / "ui")
        run("drive", bend, "writfs/drive/Model.bend", "-o", directory / "drive.mjs")
        run("directory-sync", bend, "writfs/DirectorySync.bend", "-o", directory / "directory-sync.mjs")
        run("storage", sys.executable, DRIVE / "S3Fixture.py", "--package", fixture,
            "--output", out / "private-storage", "--logs", logs / "storage", "--archive", args.s3_archive.resolve(),
            "--exchange-policy", policy, "--exchange-evm", evm, timeout=720)
        verify_output(logs / "storage/drive-native.txt", "ALL 24 NATIVE DRIVE CHECKS PASSED", 24)
        verify_output(logs / "storage/exchange-s3.txt", "ALL EXCHANGE S3 CHECKS PASSED", 25)
    print("All selected Exchange checks passed. Private logs are in", logs)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--output", type=Path, required=True)
    cli.add_argument("--bend", default="bend")
    cli.add_argument("--native", action="store_true", help="Compare native CPU and JavaScript output")
    cli.add_argument("--verdict", action="store_true", help="Require the installed independent BendTT kernel")
    cli.add_argument("--offline", action="store_true", help="Use only the local npm cache")
    cli.add_argument("--node-archive", type=Path, help="Build twice and exercise the extracted Linux x64 package")
    cli.add_argument("--s3-archive", type=Path, help="Run both S3 probes with the pinned Linux fixture")
    cli.add_argument("--browser", action="append", choices=("chromium", "firefox", "webkit"),
                     help="Exercise an installed Playwright engine and private device credentials")
    options = cli.parse_args()
    if options.s3_archive and not options.node_archive:
        cli.error("--s3-archive requires --node-archive")
    if len(options.browser or []) != len(set(options.browser or [])):
        cli.error("Choose each browser once")
    main(options)
