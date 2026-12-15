#!/usr/bin/env python3
"""Build the pinned local EVM signature codec outside the source tree."""
import argparse
import hashlib
from pathlib import Path
import shutil
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
EXPECTED = "23b136ef3f54e6ffa428f18849a58bad27fb41c9786435d0ffe402db213e9c5f"


def build(out):
    if out.is_relative_to(HERE.parents[3]) or out.exists():
        raise ValueError("Use a new file in a build directory outside the repository")
    with tempfile.TemporaryDirectory(dir=out.parent) as path:
        temp = Path(path)
        for name in ("package.json", "package-lock.json", "evm.mjs"):
            shutil.copyfile(HERE / name, temp / name)
        subprocess.run(["npm", "ci", "--ignore-scripts", "--no-audit", "--no-fund"],
                       check=True, cwd=temp, timeout=120)
        subprocess.run(["./node_modules/.bin/esbuild", "evm.mjs", "--bundle", "--format=esm",
                        "--platform=browser", "--target=es2022", "--minify", "--outfile=bundle.mjs"],
                       check=True, cwd=temp, timeout=30)
        data = (temp / "bundle.mjs").read_bytes()
        if hashlib.sha256(data).hexdigest() != EXPECTED:
            raise ValueError("Unexpected EVM codec digest")
        for module in ("curves", "hashes"):
            name = f"NOBLE-{module.upper()}-LICENSE.txt"
            with (out.parent / name).open("xb") as dest:
                dest.write((temp / "node_modules/@noble" / module / "LICENSE").read_bytes())
        with out.open("xb") as dest:
            dest.write(data)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    build(parser.parse_args().output.resolve())
