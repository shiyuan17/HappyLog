"""Create a high line density input for the optional WebView scroll test."""
import argparse

parser = argparse.ArgumentParser()
parser.add_argument("path")
parser.add_argument("--gb", type=int, choices=[10, 100], default=10)
args = parser.parse_args()

with open(args.path, "xb") as out:
    for i in range(64):
        out.write(f"10:00:{i%60:02} INFO service=demo trace=A{i} msg=read took=123ms\n".encode())
    block = b"x\n" * 500_000
    for _ in range(args.gb * 1000):
        out.write(block)
