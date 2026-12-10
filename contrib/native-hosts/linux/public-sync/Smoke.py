#!/usr/bin/env python3
"""Native OS/package acceptance probe; release decisions remain in Bend."""
import argparse
from contextlib import ExitStack
import concurrent.futures
import errno
import hashlib
import json
import os
import resource
from pathlib import Path
import select
import subprocess
import time


def check(condition, name):
    if not condition:
        raise AssertionError(name)
    print("PASS: " + name, flush=True)


def wait_for(predicate, name, seconds=30):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(.1)
    raise AssertionError("timeout: " + name)


class Probe:
    def __init__(self, package, base):
        self.package, self.base = package.resolve(), base.resolve()
        self.exe = self.package / "writ-linux"
        self.base.mkdir(mode=0o700)  # A fresh directory is mandatory.
        self.store = self.base / "store"
        self.processes, self.logs = {}, {}
        self.run("seed", self.store)

    def run(self, *args, success=True):
        result = subprocess.run([self.exe, *map(str, args)], text=True,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                timeout=300 if args[0] in ("stop", "remove") else 40)
        if success and result.returncode:
            raise AssertionError(result.stdout)
        return result

    def start(self, name, fail=False):
        root = self.base / name
        count = len(self.logs)
        log = self.base / f"{name}-{count}.log"
        args = [self.exe, "serve", root, self.store, self.package / "node",
                self.package / "node-policy.mjs", self.package / "public-sync.mjs"]
        if fail:
            args.append("--fail-writeback")
        with log.open("w") as output:
            proc = subprocess.Popen(args, stdout=output, stderr=output)
        self.processes[root] = proc
        self.logs[(root, count)] = log

        def ready():
            if proc.poll() is not None:
                raise AssertionError(log.read_text())
            return "READY " in log.read_text()
        wait_for(ready, "native mount ready")
        return root

    def info(self, root):
        return json.loads(self.run("inspect", root).stdout)

    def synced(self, root, expected):
        wait_for(lambda: self.info(root)["inSync"], "matching save marked in sync")
        check((root / "hello.txt").read_bytes() == expected, "saved bytes match exactly")

    def stop(self, root):
        self.run("stop", root)
        check(self.processes[root].wait(timeout=10) == 0, "provider stops cleanly")
        check(not self.info(root)["mounted"], "owned mount detached")

    def crash(self, root):
        self.processes[root].kill()
        self.processes[root].wait(timeout=10)

    def recovery_contains(self, root, expected):
        key = hashlib.sha256(str(root).encode()).hexdigest()
        return any(p.read_bytes() == expected for p in (self.store / "roots" / key / "recovery").glob("*.bin"))

    def fresh_read(self, name, expected):
        root = self.start(name)
        check(self.info(root)["onDisk"] == 0, "fresh root starts unhydrated")
        check((root / "hello.txt").read_bytes() == expected, "fresh root reads durable backing bytes")
        self.stop(root)

    def close(self):
        for root, proc in self.processes.items():
            if proc.poll() is None:
                result = self.run("stop", root, success=False)
                if result.returncode:
                    proc.kill()
                proc.wait(timeout=10)
            self.run("remove", root, self.store, success=False)


def exercise(probe):
    root = probe.start("ordinary")
    hello = root / "hello.txt"
    info = probe.info(root)
    check(os.listdir(root) == ["hello.txt"] and hello.stat().st_size == 77 and hello.stat().st_blocks == 0,
          "metadata listing exposes logical size without payload allocation")
    check(info["fetchedBytes"] == 0 and info["onDisk"] == 0 and info["inSync"],
          "metadata-only root fetches zero payload bytes")
    original = hello.read_bytes()
    check(len(original) == 77 and original.startswith(b"Hello from Writ!"), "first read hydrates public fixture")
    check(probe.info(root)["fetchedBytes"] == 77, "hydration fetch counted exactly once")

    head = (probe.store / "head").read_bytes()
    with hello.open("wb", buffering=0) as writer:
        writer.write(b"part one")
        check(hello.read_bytes() == b"part one" and (probe.store / "head").read_bytes() == head,
              "closing a reader leaves an ongoing save unpublished")
        writer.write(b" and part two")
        os.fsync(writer.fileno())
    probe.synced(root, b"part one and part two")

    # A retained descriptor tests writes themselves, not just an open blocked
    # by path lookup. Rename is a second independent native operation.
    fd = os.open(hello, os.O_RDWR)
    temporary = root / "pending.tmp"
    temporary.write_bytes(b"replacement queued behind native guard\n")
    lock = subprocess.Popen([probe.exe, "probe-lock", root], stdin=subprocess.PIPE,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    try:
        check(bool(select.select([lock.stdout], [], [], 10)[0]), "native guard probe responds")
        check(lock.stdout.readline().strip() == "LOCK_PROBE_READY", "commit guard retained")
        with concurrent.futures.ThreadPoolExecutor(2) as workers:
            write = workers.submit(os.pwrite, fd, b"guarded", 0)
            rename = workers.submit(os.replace, temporary, root / "renamed.tmp")
            time.sleep(.3)
            blocked = not write.done() and not rename.done()
            lock.stdin.write("RELEASE\n"); lock.stdin.flush()
            check(lock.wait(timeout=10) == 0, "native guard released")
            check(blocked, "competing write and rename block throughout commit guard")
            check(write.result(timeout=10) == 7, "queued native write resumes")
            rename.result(timeout=10)
    finally:
        os.close(fd)
        if lock.poll() is None:
            lock.kill(); lock.wait(timeout=10)

    saved = b"short save\n"
    hello.write_bytes(saved)
    probe.synced(root, saved)
    check(probe.recovery_contains(root, saved), "ordinary save keeps recovery bytes")
    probe.crash(root)
    probe.fresh_read("fresh-after-kill", saved)
    root = probe.start("ordinary")  # Same-root dead-mount recovery.
    check((root / "hello.txt").read_bytes() == saved, "same-root restart retains committed cache")
    replacement = b"atomic editor replacement\n"
    (root / "editor.tmp").write_bytes(replacement)
    os.replace(root / "editor.tmp", root / "hello.txt")
    probe.synced(root, replacement)
    probe.stop(root)
    check((root / "hello.txt").read_bytes() == replacement, "stop materializes hydrated bytes")
    offline = b"edited while provider was stopped\n"
    (root / "hello.txt").write_bytes(offline)
    root = probe.start("ordinary")
    probe.synced(root, offline)
    probe.fresh_read("fresh-offline", offline)
    (root / "hello.txt").write_bytes(b"")
    probe.synced(root, b"")
    probe.fresh_read("fresh-empty", b"")
    (root / "hello.txt").write_bytes(offline)
    probe.synced(root, offline)
    probe.stop(root)

    failed = probe.start("failure", fail=True)
    unsaved = b"retain my failed local save\n"
    (failed / "hello.txt").write_bytes(unsaved)
    wait_for(lambda: probe.recovery_contains(failed, unsaved), "failed write recovery")
    check(not probe.info(failed)["inSync"], "failed backing write stays out of sync")
    check((failed / "hello.txt").read_bytes() == unsaved, "failed write preserves local bytes")
    probe.fresh_read("fresh-failure", offline)
    probe.crash(failed)
    failed = probe.start("failure")
    probe.synced(failed, unsaved)
    probe.fresh_read("fresh-retry", unsaved)
    probe.stop(failed)

    winner, stale = probe.start("winner"), probe.start("stale")
    winner_bytes, stale_bytes = b"winning save\n", b"stale local edit must survive\n"
    (winner / "hello.txt").write_bytes(winner_bytes)
    probe.synced(winner, winner_bytes)
    (stale / "hello.txt").write_bytes(stale_bytes)
    wait_for(lambda: probe.recovery_contains(stale, stale_bytes), "stale recovery")
    check(not probe.info(stale)["inSync"], "stale base is not marked in sync")
    probe.stop(stale)
    check((stale / "hello.txt").read_bytes() == stale_bytes, "stop retains conflicting local bytes")
    stale = probe.start("stale")
    time.sleep(.7)
    check(not probe.info(stale)["inSync"], "restart never silently rebases conflict")
    probe.fresh_read("fresh-conflict", winner_bytes)
    probe.stop(stale)

    # Busy cleanup must fail without deleting the provider or detaching files.
    held = os.open(winner / "hello.txt", os.O_RDONLY)
    try:
        check(probe.run("stop", winner, success=False).returncode != 0, "cleanup refuses live file handles")
        check(probe.info(winner)["mounted"], "refused cleanup leaves provider available")
    finally:
        os.close(held)
    probe.stop(winner)
    check((winner / "hello.txt").read_bytes() == winner_bytes, "cleanup preserves winner bytes")
    print("ALL LINUX NATIVE PARITY CHECKS PASSED", flush=True)


def exercise_large(probe):
    root = probe.start("large-edit")
    # Non-aligned binary file spans many 64 KiB chunks with a short tail.
    payload = bytes(range(256)) * (8 * 1024 * 1024 // 256) + b"final writ bytes!"
    temporary = root / "large-save.tmp"
    temporary.write_bytes(payload)
    os.replace(temporary, root / "hello.txt")
    probe.synced(root, payload)
    check(probe.recovery_contains(root, payload), "large edit is independently recoverable")
    probe.stop(root)
    probe.fresh_read("large-reopen", payload)


def wide_file(probe):
    boundary = 1 << 32
    size = boundary + 17
    root = probe.start("wide-edit")
    # More than one directory reply and more than the former 128 retained handles.
    names = {f"editor-{i:03}-temporary" for i in range(260)}
    with ExitStack() as opened:
        for name in sorted(names):
            opened.enter_context((root / name).open("xb"))
        check(set(os.listdir(root)) == names | {"hello.txt"}, "directory cookies list every open editor file")
    for name in names:
        (root / name).unlink()
    temporary = root / "wide.tmp"
    with temporary.open("w+b", buffering=0) as f:
        f.truncate(size)
        os.pwrite(f.fileno(), b"head", 0)
        os.pwrite(f.fileno(), b"across32", boundary - 4)
        os.pwrite(f.fileno(), b"tail", size - 4)
        check(os.pread(f.fileno(), 8, boundary - 4) == b"across32", "mounted write and read span offset 2^32")

    expected = hashlib.sha256()
    zeros = bytes(1024 * 1024)
    position = 0
    for offset, marker in ((0, b"head"), (boundary - 4, b"across32"), (size - 4, b"tail")):
        while offset > position:
            count = min(len(zeros), offset - position)
            expected.update(memoryview(zeros)[:count])
            position += count
        expected.update(marker)
        position += len(marker)

    os.replace(temporary, root / "hello.txt")
    check(probe.info(root)["inSync"], "wide replacement persisted and reread")
    probe.crash(root)
    fresh = probe.start("wide-fresh")
    info = probe.info(fresh)
    check(info["size"] == size and info["fetchedBytes"] == 0, "wide listing retains length without hydration")

    def checksum(path):
        digest = hashlib.sha256()
        with path.open("rb") as file:
            while block := file.read(len(zeros)):
                digest.update(block)
        return digest.digest()

    check(checksum(fresh / "hello.txt") == expected.digest(), "fresh mount returns every byte of the wide revision")
    key = hashlib.sha256(str(root).encode()).hexdigest()
    recovery = probe.store / "roots" / key / "recovery"
    check(any(p.stat().st_size == size and checksum(p) == expected.digest() for p in recovery.glob("*.bin")),
          "recovery copy has the full 64-bit length and independent digest")
    probe.stop(fresh)


def capacity(probe):
    root = probe.start("writer")
    pid = probe.processes[root].pid
    saved_limit = resource.prlimit(pid, resource.RLIMIT_FSIZE)
    try:
        resource.prlimit(pid, resource.RLIMIT_FSIZE, (1 << 20, saved_limit[1]))
        with (root / "limit.tmp").open("xb", buffering=0) as temp:
            try:
                os.pwrite(temp.fileno(), b"x", 1 << 20)
            except OSError as error:
                if error.errno != errno.EFBIG:
                    raise
            else:
                raise AssertionError("write exceeded the native file-size limit")
        check(probe.info(root)["mounted"], "the host file-size limit returns EFBIG and keeps the mount serving")
    finally:
        resource.prlimit(pid, resource.RLIMIT_FSIZE, saved_limit)
    (root / "limit.tmp").unlink()
    hello = root / "hello.txt"
    head = (probe.store / "head").read_bytes()
    body = bytes(range(256)) * 8192
    with hello.open("wb", buffering=0) as edit, (probe.base / "reserved").open("w+b") as reserve:
        edit.write(body)
        available = os.statvfs(probe.base)
        reservation = available.f_bavail * available.f_frsize - (192 << 10)
        os.posix_fallocate(reserve.fileno(), 0, reservation)
        # First exhaust recovery space, then allow one snapshot but too little for a version.
        for reserved in (reservation, reservation - len(body)):
            reserve.truncate(reserved)
            try:
                os.fsync(edit.fileno())
            except OSError as error:
                if error.errno != errno.ENOSPC:
                    raise
            else:
                raise AssertionError("fsync succeeded on a full store")
            check((probe.store / "head").read_bytes() == head and not probe.info(root)["inSync"],
                  "ENOSPC reached the writer and preserved the previous head")
            check(hello.read_bytes() == body and not list(probe.store.rglob("tmp-*")),
                  "the local edit survived and partial staging files were removed")
        reserve.truncate(0)
        os.fsync(edit.fileno())
    check(probe.info(root)["inSync"], "the same open file can retry after space is freed")
    check(len(list(probe.store.rglob("*.bin"))) == 1, "retry reused the complete recovery copy")
    probe.fresh_read("retry", body)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--package", type=Path, required=True)
    parser.add_argument("--base", type=Path, required=True)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--capacity", action="store_true", help="exercise ENOSPC on a dedicated small filesystem")
    mode.add_argument("--wide", action="store_true", help="also round-trip 4 GiB + 17 bytes")
    args = parser.parse_args()
    if args.capacity:
        mount = args.base.resolve().parent
        space = os.statvfs(mount)
        if not mount.is_mount() or not (8 << 20) < space.f_blocks * space.f_frsize < (64 << 20):
            parser.error("--capacity requires --base directly under a disposable 8–64 MiB mount")
    probe = Probe(args.package, args.base)
    try:
        if args.capacity:
            capacity(probe)
        else:
            exercise(probe)
            exercise_large(probe)
            if args.wide:
                wide_file(probe)
    finally:
        probe.close()
