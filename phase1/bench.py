"""Time a release build, checking a mathematical oracle independent of the reader."""

import argparse
import json
import platform
import subprocess
import sys
from pathlib import Path
from statistics import median

from generate import ABSENT, MARKER

ROOT = Path(__file__).resolve().parent
BIN = (
    ROOT
    / "target"
    / "release"
    / ("happylog-probe.exe" if sys.platform == "win32" else "happylog-probe")
)


def require(ok, what):
    if not ok:
        raise ValueError(what)


def case(data, manifest, config, needle, cancel=False):
    paths = [data / name for name in manifest["files"]]
    chunk, stride, jobs, cache = config
    args = [
        BIN,
        "cancel" if cancel else "scan",
        str(chunk),
        str(stride),
        str(jobs),
        cache,
        needle,
        *paths,
    ]
    r = json.loads(subprocess.check_output(args))
    if cancel:
        require(
            not r["complete"] and 0 < r["bytes"] < manifest["bytes"],
            "did not interrupt a live scan",
        )
        return r
    require(
        r["complete"] and r["bytes"] == manifest["bytes"] and r["rows"] == manifest["rows"],
        "incomplete files",
    )
    require(
        r["hits"] == manifest["expected"][needle] and r["head_rows"] == 48,
        "search count or head failed",
    )
    n = len(paths)
    length = manifest["bytes"] // n
    lines = manifest["rows"] // n
    require(
        r["index_bytes"] == (8 * n * ((lines + stride - 1) // stride) if stride else 0),
        "index size",
    )
    if needle == MARKER.decode():
        suffix = 3 if paths[-1].suffix == ".jsonl" else 2
        require(
            r["first"] == [n - 1, length - len(MARKER) - suffix] and r["tail_hit"], "end marker"
        )
    elif needle == ABSENT:
        require(r["first"] is None and not r["tail_hit"], "unexpected match")
    # Row pairs are 400+600 bytes. Twice per file check recovery from a checkpoint.
    require(
        r["offsets"] == ([length // 2, length - 600] * n if stride else []), "wrong source offsets"
    )
    return r


def run(data, out, rounds, matrix):
    m = json.loads((data / "manifest.json").read_text(encoding="utf-8"))
    default = (1024, 256, 2, "normal")
    configs = [default]
    if matrix:
        configs += [
            (64, 256, 2, "normal"),
            (4096, 256, 2, "normal"),
            (1024, 256, 1, "normal"),
            (1024, 256, 4, "normal"),
            (1024, 0, 2, "normal"),
            (1024, 1, 2, "normal"),
        ]
        if sys.platform == "darwin":
            configs.append((1024, 256, 2, "nocache"))
    records = []
    with out.open("x", encoding="utf-8") as f:

        def save(obj):
            print(json.dumps(obj, separators=(",", ":")), file=f, flush=True)

        save({"dataset": m, "platform": platform.platform(), "rounds": rounds})
        for i in range(rounds):
            for config in configs[i % len(configs) :] + configs[: i % len(configs)]:
                r = case(data, m, config, ABSENT)
                r.update(config=config, trial=i + 1, needle=ABSENT)
                save(r)
                records.append(r)
            tail = case(data, m, default, MARKER.decode())
            save(dict(tail, config=default, trial=i + 1, needle=MARKER.decode()))
            if m["mode"] != "smoke":
                save(
                    dict(
                        case(data, m, default, ABSENT, True),
                        config=default,
                        trial=i + 1,
                        needle=ABSENT,
                    )
                )
            print("verified trial", i + 1, flush=True)
        save(dict(case(data, m, default, "ERROR"), config=default, trial=1, needle="ERROR"))
    for cfg in configs:
        results = [r for r in records if r["config"] == cfg]
        times = [r["scan_ms"] for r in results]
        print(
            cfg,
            "median/max ms",
            round(median(times), 2),
            round(max(times), 2),
            "peak MiB",
            round(max(r["rss_bytes"] for r in results) / 2**20, 2),
        )


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("data", type=Path)
    ap.add_argument("out", type=Path)
    ap.add_argument("--rounds", type=int, default=5)
    ap.add_argument(
        "--matrix",
        action="store_true",
        help="Compare chunk size, worker count, stride, and macOS cache hints",
    )
    opt = ap.parse_args()
    run(opt.data, opt.out, opt.rounds, opt.matrix)
