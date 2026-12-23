import subprocess
import sys
import time

duration = int(sys.argv[2]) if len(sys.argv) > 2 else 7200
process = subprocess.Popen([sys.argv[1], "--stdin"], stdin=subprocess.PIPE)
begin = time.monotonic()
sequence = 0
try:
    for tick in range(duration * 10):
        batch = 1000 if tick < 18000 else 100
        stamp = int(time.time() * 1000)
        lines = []
        for index in range(batch):
            sequence += 1
            marker = "tail-marker" if tick == duration * 10 - 1 and index == batch - 1 else ""
            lines.append(f"INFO HL-SOAK {sequence} {stamp} {marker}".ljust(499))
        process.stdin.write(("\n".join(lines) + "\n").encode())
        process.stdin.flush()
        if tick % 600 == 0:
            rss = subprocess.check_output(["ps", "-o", "rss=", "-p", str(process.pid)], text=True)
            print(f"seconds={tick//10} main_rss_KiB={rss.strip()} sequence={sequence}", flush=True)
        time.sleep(max(0, begin + (tick + 1) / 10 - time.monotonic()))
    process.stdin.close()
    sys.exit(process.wait(timeout=30))
finally:
    if process.poll() is None:
        process.terminate()
