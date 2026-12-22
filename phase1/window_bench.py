"""Run the raw-line viewport in a real desktop window, using generated fixtures only."""

import argparse
import json
import subprocess
import sys
from pathlib import Path
from threading import Timer

from bench import ROOT, require

APP = (
    ROOT
    / "desktop"
    / "target"
    / "release"
    / ("happylog-window.exe" if sys.platform == "win32" else "happylog-window")
)


def pipe_run():
    # A missing final LF is intentional. Each preceding line is exactly 500 bytes.
    payload = b"".join((b"%09d " % i) + b"x" * 489 + b"\n" for i in range(20000))
    with subprocess.Popen([APP, "pipe"], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
        timeout = Timer(45, proc.kill)
        timeout.start()
        try:
            proc.stdin.write(payload[:5000])
            proc.stdin.flush()
            first = json.loads(proc.stdout.readline())
            require(0 < first.get("painted", 0) <= 10, ("no pre-EOF paint", first))
            proc.stdin.write(payload[5000:] + b"last")
            proc.stdin.close()
            proc.wait(timeout=30)
            result = json.loads(proc.stdout.read())
            result["first_batch_displayed"] = first["painted"]
        finally:
            timeout.cancel()
            if proc.poll() is None:
                proc.kill()
    m = result["ui"]
    require(
        proc.returncode == 0
        and m.get("before_eof")
        and m["seen"] == 20001
        and m["rendered_through"] == 20001
        and m["retained"] == 16778
        and m["oversized"] == 0,
        ("pipe reception, retention or live rendering failed", result),
    )
    return result


def files_run(data, seconds):
    meta = json.loads((data / "manifest.json").read_text(encoding="utf-8"))
    files = [data / name for name in meta["files"]]
    raw = subprocess.check_output([APP, str(seconds), *files], timeout=seconds + 60)
    result = json.loads(raw)
    m = result["ui"]
    require(m["loaded_rows"] >= 48 and m["scanned_bytes"] > 0 and m["files"] == len(files), result)
    require(
        m["elapsed_ms"] >= seconds * 1000 - 100 and m["frames"] >= 100,
        ("short sample or inactive window", result),
    )
    return result


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("data", help='A generated directory or "pipe"')
    ap.add_argument("out", type=Path)
    args = ap.parse_args()
    with args.out.open("x", encoding="utf-8") as out:
        for duration in [0] if args.data == "pipe" else [60, 3, 3, 3, 3]:
            item = pipe_run() if duration == 0 else files_run(Path(args.data), duration)
            print(json.dumps(item), file=out, flush=True)
            print(item, flush=True)
