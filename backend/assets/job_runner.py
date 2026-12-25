#!/usr/bin/env python3
"""LabX batch job runner.

Runs a command, writes stdout/stderr to log files and keeps a status.json up to date, so the
platform can follow the job even after the backend (or the user's browser) went away.

    job_runner.py --dir JOBDIR --cwd PROJECTDIR [--timeout SECONDS] -- command args...

Uses only the standard library (Python 3.8+).
"""
import argparse
import json
import os
import signal
import socket
import subprocess
import sys
import time
from datetime import datetime, timezone


def now():
    return datetime.now(timezone.utc).isoformat()


def write_status(path, data):
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        json.dump(data, f)
    os.replace(tmp, path)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--dir", required=True)
    p.add_argument("--cwd", required=True)
    p.add_argument("--timeout", type=int, default=0)
    p.add_argument("cmd", nargs=argparse.REMAINDER)
    a = p.parse_args()
    cmd = a.cmd[1:] if a.cmd and a.cmd[0] == "--" else a.cmd
    if not cmd:
        print("no command", file=sys.stderr)
        return 2

    os.makedirs(a.dir, exist_ok=True)
    status_file = os.path.join(a.dir, "status.json")
    status = {"state": "running", "runnerPid": os.getpid(), "host": socket.gethostname(), "startedAt": now()}
    write_status(status_file, status)

    out = open(os.path.join(a.dir, "stdout.log"), "ab", buffering=0)
    err = open(os.path.join(a.dir, "stderr.log"), "ab", buffering=0)
    env = dict(os.environ, PYTHONUNBUFFERED="1")
    kwargs = {}
    if os.name == "posix":
        kwargs["start_new_session"] = True
    else:
        kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP  # type: ignore[attr-defined]

    if os.name == "nt" and len(cmd) == 3 and cmd[0].lower() in ("cmd", "cmd.exe") and cmd[1].lower() == "/c":
        # A shell command on Windows: give cmd the line verbatim. As a list, subprocess would escape the
        # command's own quotes (\"), and a quoted program path would no longer be found.
        cmd = 'cmd /d /s /c "%s"' % cmd[2]

    try:
        child = subprocess.Popen(cmd, cwd=a.cwd, stdout=out, stderr=err, stdin=subprocess.DEVNULL, env=env, **kwargs)
    except Exception as e:  # command not found etc.
        err.write(("Failed to start: %s\n" % e).encode())
        status.update(state="failed", exitCode=127, finishedAt=now())
        write_status(status_file, status)
        return 127

    status["pid"] = child.pid
    write_status(status_file, status)
    cancelled = {"v": False}

    def kill_child(*_):
        cancelled["v"] = True
        try:
            if os.name == "posix":
                os.killpg(child.pid, signal.SIGTERM)
                time.sleep(3)
                os.killpg(child.pid, signal.SIGKILL)
            else:
                subprocess.call(["taskkill", "/T", "/F", "/PID", str(child.pid)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except Exception:
            pass

    signal.signal(signal.SIGTERM, kill_child)
    if hasattr(signal, "SIGINT"):
        signal.signal(signal.SIGINT, kill_child)

    timed_out = False
    try:
        code = child.wait(timeout=a.timeout if a.timeout > 0 else None)
    except subprocess.TimeoutExpired:
        timed_out = True
        err.write(b"\n[labx] time limit reached, stopping job\n")
        kill_child()
        code = child.wait()

    if timed_out:
        state = "timeout"
    elif cancelled["v"]:
        state = "cancelled"
    else:
        state = "completed" if code == 0 else "failed"
    status.update(state=state, exitCode=code, finishedAt=now())
    write_status(status_file, status)
    return code


if __name__ == "__main__":
    sys.exit(main())
