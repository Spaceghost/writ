"""Run the Linux publication slot probe with a sealed, non-executable file."""

import fcntl
import os
from pathlib import Path
import subprocess
import sys


def main():
    if len(sys.argv) not in (8, 9, 10):
        raise SystemExit("usage: check-publication-slot.py RECEIVER RECOVERY COMMIT AUTHORITY TESTS "
                         "SLOT_HELPER WITNESS_HELPER [SUPERVISOR_TESTS [SUPERVISOR_NATIVE]]")
    noexec_seal = getattr(os, "MFD_NOEXEC_SEAL", 0x0008)
    fd = os.memfd_create("writ-receiver-probe", os.MFD_ALLOW_SEALING | noexec_seal)
    with os.fdopen(fd, "wb") as artifact:
        block = bytes(range(256)) * 256
        for _ in range(128):
            artifact.write(block)
        artifact.write(b"writ final bytes!")
        artifact.flush()
        seals = fcntl.F_SEAL_SEAL | fcntl.F_SEAL_WRITE | fcntl.F_SEAL_GROW | fcntl.F_SEAL_SHRINK
        fcntl.fcntl(fd, fcntl.F_ADD_SEALS, seals)
        test = Path(__file__).with_suffix(".mjs")
        subprocess.run(["node", str(test), *sys.argv[1:8], str(fd), *sys.argv[8:]], pass_fds=(fd,), check=True)


if __name__ == "__main__":
    main()
