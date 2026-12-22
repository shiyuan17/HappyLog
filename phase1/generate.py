"""Create a fresh, disposable benchmark directory. Never rewrite an existing one."""

import argparse
import ctypes
import json
import os
import shutil
import sys
import time
from pathlib import Path

MARKER = b"HAPPYLOG_ONLY_AT_EOF"
ABSENT = "HAPPYLOG_NEVER_PRESENT"
ROW_BYTES = 500  # mean of consecutive 400 and 600 byte records


def templates(kind, file_id):
    rows = []
    for i in range(100):
        level = "ERROR" if i == 0 else "INFO"
        op, detail = (
            ("sql", "SELECT total FROM reports WHERE id=42")
            if i % 2
            else ("http", "GET /reports/42")
        )
        prefix = f"2026-01-02T10:21:{i % 60:02}.123+08:00"
        if kind == "jsonl":
            s = (
                f'{{"ts":"{prefix}","level":"{level}","service":"report","kind":"{op}",'
                f'"trace":"{file_id:02}-%09d","duration_ms":{i * 50},"message":"{detail} '
            )
            end = b'"}\n'
        else:
            s = (
                f"{prefix} {level} service=report kind={op} trace={file_id:02}-%09d "
                f'duration_ms={i * 50} message="{detail} '
            )
            end = b'"\n'
        # Reserve space at the end of the very last record for the search oracle.
        length = 400 if i % 2 == 0 else 600
        pad = length - len(s.encode()) - 5 - len(end)  # %09d expands from 4 to 9
        rows.append(s.encode() + b"x" * pad + end)
    return rows


def clone(src, dst):
    # No ordinary-copy fallback: on the small test machine 100 GB would not fit.
    lib = ctypes.CDLL(None, use_errno=True)
    if lib.clonefile(os.fsencode(src), os.fsencode(dst), 0):
        raise OSError(ctypes.get_errno(), "APFS clonefile failed")


def generate(directory, size, layout):
    count, rows = {
        "smoke": (4, 10000),
        "10": (4, 5_000_000),
        "100": (20, 10_000_000),
        "clone100": (20, 10_000_000),
    }[size]
    cloned = size == "clone100"
    if cloned and sys.platform != "darwin":
        raise SystemExit("clone100 requires macOS with clonefile support")
    budget = rows * ROW_BYTES * (2 if cloned and layout == "mixed" else 1 if cloned else count)
    reserve = 25_000_000_000 if size == "100" else 5_000_000_000
    if shutil.disk_usage(directory.parent).free < budget + reserve:
        raise SystemExit("Insufficient space for the selected data and reserve")
    directory.mkdir()
    started = time.monotonic()
    files, sources = [], {}
    for f in range(count):
        kind = ("text" if f % 2 == 0 else "jsonl") if layout == "mixed" else layout
        path = directory / f"{f:02}.{kind}"
        if shutil.disk_usage(directory).free < reserve + (
            0 if cloned and kind in sources else rows * ROW_BYTES
        ):
            raise SystemExit("Disk reserve reached. Incomplete dataset has no manifest.")
        if cloned and kind in sources:
            clone(sources[kind], path)
        else:
            data = templates(kind, f)
            with path.open("xb") as out:
                for start in range(0, rows, 10000):
                    out.write(b"".join(data[n % 100] % n for n in range(start, start + 10000)))
                out.flush()
                os.fsync(out.fileno())
            sources[kind] = path
        if f == count - 1:
            with path.open("r+b") as out:
                # Before the JSON closing quote/brace or the text closing quote.
                out.seek(-len(MARKER) - (3 if kind == "jsonl" else 2), 2)
                out.write(MARKER)
                out.flush()
                os.fsync(out.fileno())
        assert path.stat().st_size == rows * ROW_BYTES
        files.append(path.name)
    info = {
        "files": files,
        "mode": size,
        "layout": layout,
        "shared_extents": cloned,
        "bytes": rows * ROW_BYTES * count,
        "rows": rows * count,
        "expected": {ABSENT: 0, MARKER.decode(): 1, "ERROR": rows * count // 100},
        "creation_s": round(time.monotonic() - started, 3),
    }
    (directory / "manifest.json").write_text(json.dumps(info, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(info))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--size", choices=["smoke", "10", "100", "clone100"], default="smoke")
    parser.add_argument("--layout", choices=["mixed", "text", "jsonl"], default="mixed")
    args = parser.parse_args()
    generate(args.directory, args.size, args.layout)
