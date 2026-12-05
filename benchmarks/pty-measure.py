#!/usr/bin/env python3
"""Measure one command in a real pty and print JSON.

Modes:
  first   spawn until the first frame's synchronized-output end (ESC[?2026l)
  exit    spawn until the process exits
  sample  wait for the first frame, then report peak RSS and CPU over a window
  run     run to exit and return stdout

Used by benchmarks/node-vs-native.ts. Requires python3 (the same pty helper
the prompt tests already use).
"""
import argparse
import fcntl
import json
import os
import pty
import select
import signal
import struct
import subprocess
import sys
import termios
import threading
import time
import tty

FRAME_END = b"\x1b[?2026l"
CLK = os.sysconf("SC_CLK_TCK") if hasattr(os, "sysconf") else 100


def spawn(command, env, cols, rows):
    master, slave = pty.openpty()
    tty.setraw(slave)
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
    started = time.perf_counter_ns()
    process = subprocess.Popen(
        command,
        stdin=slave,
        stdout=slave,
        stderr=slave,
        env=env,
        close_fds=True,
        start_new_session=True,
    )
    os.close(slave)
    return master, process, started


def kill(master, process):
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except OSError:
        pass
    try:
        process.wait(timeout=2)
    except Exception:
        pass
    try:
        os.close(master)
    except OSError:
        pass


def drain(master, out, stop):
    while not stop.is_set():
        ready, _, _ = select.select([master], [], [], 0.05)
        if master in ready:
            try:
                chunk = os.read(master, 65536)
            except OSError:
                break
            if not chunk:
                break
            out.extend(chunk)


def first_frame(master, timeout, started):
    out = bytearray()
    deadline = time.time() + timeout
    while time.time() < deadline:
        ready, _, _ = select.select([master], [], [], 0.05)
        if master in ready:
            try:
                chunk = os.read(master, 65536)
            except OSError:
                break
            if not chunk:
                break
            out.extend(chunk)
            if FRAME_END in out:
                return (time.perf_counter_ns() - started) / 1e6
    raise RuntimeError(f"no frame within {timeout}s: {bytes(out[:120])!r}")


def cpu_seconds(pid):
    """Cumulative CPU seconds, from /proc on Linux or ps on other Unixes."""
    try:
        fields = open(f"/proc/{pid}/stat").read().split()
        return (int(fields[13]) + int(fields[14])) / CLK
    except OSError:
        out = subprocess.check_output(["ps", "-o", "time=", "-p", str(pid)], text=True).strip()
        days = 0
        if "-" in out:
            day, out = out.split("-", 1)
            days = int(day)
        parts = out.split(":")
        seconds = float(parts[-1])
        if len(parts) >= 2:
            seconds += int(parts[-2]) * 60
        if len(parts) >= 3:
            seconds += int(parts[-3]) * 3600
        return days * 86400 + seconds


def peak_rss_kb(pid):
    try:
        for line in open(f"/proc/{pid}/status"):
            if line.startswith("VmHWM:"):
                return int(line.split()[1])
    except OSError:
        pass
    try:
        out = subprocess.check_output(["ps", "-o", "rss=", "-p", str(pid)], text=True).strip()
        return int(out)
    except Exception:
        return 0


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=["first", "exit", "sample", "run"], required=True)
    parser.add_argument("--cols", type=int, default=120)
    parser.add_argument("--rows", type=int, default=40)
    parser.add_argument("--timeout", type=float, default=15.0)
    parser.add_argument("--warm", type=float, default=0.5)
    parser.add_argument("--duration", type=float, default=2.0)
    parser.add_argument("command", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    command = args.command[1:] if args.command and args.command[0] == "--" else args.command
    env = dict(os.environ)
    env.setdefault("TERM", "xterm-256color")
    master, process, started = spawn(command, env, args.cols, args.rows)
    try:
        if args.mode == "first":
            print(json.dumps({"first_frame_ms": first_frame(master, args.timeout, started)}))
        elif args.mode == "exit":
            out = bytearray()
            deadline = time.time() + args.timeout
            while time.time() < deadline and process.poll() is None:
                ready, _, _ = select.select([master], [], [], 0.05)
                if master in ready:
                    try:
                        chunk = os.read(master, 65536)
                    except OSError:
                        break
                    out.extend(chunk)
            exit_ms = (time.perf_counter_ns() - started) / 1e6
            process.wait(timeout=2)
            print(json.dumps({"exit_ms": exit_ms}))
        elif args.mode == "sample":
            out = bytearray()
            stop = threading.Event()
            thread = threading.Thread(target=drain, args=(master, out, stop), daemon=True)
            thread.start()
            deadline = time.time() + args.timeout
            while time.time() < deadline and FRAME_END not in out:
                time.sleep(0.01)
            if FRAME_END not in out:
                raise RuntimeError(f"no frame within {args.timeout}s")
            time.sleep(args.warm)
            start_cpu = cpu_seconds(process.pid)
            started = time.perf_counter()
            time.sleep(args.duration)
            elapsed = time.perf_counter() - started
            end_cpu = cpu_seconds(process.pid)
            rss = peak_rss_kb(process.pid)
            stop.set()
            thread.join(timeout=0.5)
            print(
                json.dumps(
                    {
                        "rss_kb": rss,
                        "cpu_percent": (end_cpu - start_cpu) / elapsed * 100.0,
                    }
                )
            )
        else:
            out = bytearray()
            deadline = time.time() + args.timeout
            while time.time() < deadline and process.poll() is None:
                ready, _, _ = select.select([master], [], [], 0.05)
                if master in ready:
                    try:
                        chunk = os.read(master, 65536)
                    except OSError:
                        break
                    out.extend(chunk)
            process.wait(timeout=2)
            while True:
                ready, _, _ = select.select([master], [], [], 0.05)
                if master not in ready:
                    break
                try:
                    chunk = os.read(master, 65536)
                except OSError:
                    break
                if not chunk:
                    break
                out.extend(chunk)
            print(json.dumps({"stdout": bytes(out).decode("utf-8", "replace")}))
    finally:
        kill(master, process)


if __name__ == "__main__":
    main()
