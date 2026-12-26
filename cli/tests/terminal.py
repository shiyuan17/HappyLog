import fcntl
import os
import pathlib
import pty
import re
import select
import signal
import subprocess
import sys
import tempfile
import termios
import time
import unittest


BINARY = os.path.abspath(sys.argv.pop(1))
TIMEOUT = 6


def read_until(fd, expected):
    data = bytearray()
    deadline = time.monotonic() + TIMEOUT
    while time.monotonic() < deadline:
        if select.select([fd], [], [], 0.1)[0]:
            block = os.read(fd, 65536)
            if not block:
                break
            data.extend(block)
            text = re.sub(rb"\x1b\[[0-9;?]*[a-zA-Z]", b"", data)
            if expected in text:
                return text
    raise AssertionError((expected, data[-300:]))


class TerminalTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = pathlib.Path(directory.name) / "test.log"
        self.path.write_text("unwanted\nINFO ready\nERROR broken\n")

    def start(self, *args, pipe=False):
        master, slave = pty.openpty()
        self.addCleanup(os.close, master)
        self.addCleanup(os.close, slave)
        termios.tcsetwinsize(slave, (24, 100))
        self.original = termios.tcgetattr(slave)

        def controlling_terminal():
            os.setsid()
            fcntl.ioctl(1, termios.TIOCSCTTY, 0)

        self.process = subprocess.Popen(
            [BINARY, "--tui", *args], stdin=subprocess.PIPE if pipe else slave,
            stdout=slave, stderr=slave, preexec_fn=controlling_terminal,
            env={**os.environ, "TERM": "xterm-256color", "DISPLAY": "", "WAYLAND_DISPLAY": ""},
        )
        self.addCleanup(self.process.wait)
        self.addCleanup(self.process.kill)
        if pipe:
            self.addCleanup(self.process.stdin.close)
        self.master, self.slave = master, slave
        read_until(master, b"HappyLog")

    def finish(self):
        self.assertEqual(self.process.wait(timeout=TIMEOUT), 0)
        self.assertEqual(termios.tcgetattr(self.slave), self.original)

    def test_pipe_keeps_keyboard_and_pause(self):
        self.start(pipe=True)
        self.process.stdin.write("INFO 已连接\n".encode())
        self.process.stdin.flush()
        read_until(self.master, "已连接".encode())
        os.write(self.master, b" ")
        read_until(self.master, b"PAUSE")
        self.process.stdin.write(b"ERROR payment-failed\n")
        self.process.stdin.flush()
        time.sleep(0.25)
        os.write(self.master, b"F")
        read_until(self.master, b"payment-failed")
        os.write(self.master, b"/payment\r")
        read_until(self.master, "命中".encode())
        os.write(self.master, b"q")
        self.finish()

    def test_follow_rotation_truncation_and_pending_line(self):
        with subprocess.Popen([BINARY, "--plain", "-f", "-n", "1", self.path],
                              stdout=subprocess.PIPE) as process:
            try:
                fd = process.stdout.fileno()
                self.assertEqual(read_until(fd, b"broken\n"), b"ERROR broken\n")
                with self.path.open("ab") as stream:
                    stream.write(b"partial")
                    stream.flush()
                    self.assertFalse(select.select([fd], [], [], 0.25)[0])
                    stream.write(b"-done\n")
                self.assertEqual(read_until(fd,b"\n"), b"partial-done\n")
                self.path.rename(self.path.with_suffix(".old"))
                time.sleep(0.2)
                self.path.write_text("INFO rotated\n")
                self.assertEqual(read_until(fd, b"\n"), b"INFO rotated\n")
                self.path.write_text("short\n")
                self.assertEqual(read_until(fd, b"\n"), b"short\n")
            finally:
                process.terminate()

    def test_resize_help_and_cleanup(self):
        self.start(self.path)
        termios.tcsetwinsize(self.slave, (12, 46))
        self.process.send_signal(signal.SIGWINCH)
        os.write(self.master, b"?")
        read_until(self.master, "快捷键".encode())
        self.process.terminate()
        self.finish()

    def test_filter_and_detail(self):
        self.start(self.path)
        os.write(self.master, b"f")
        read_until(self.master, "筛选日志".encode())
        os.write(self.master, b"\t\r")
        read_until(self.master, b"ERROR,FATAL")
        os.write(self.master, b"\r")
        read_until(self.master, "滚动详情".encode())
        os.write(self.master, b"\x03")
        self.finish()

    def test_sparse_file_tail(self):
        with self.path.open("wb") as stream:
            stream.seek(10 * 1024**3)
            stream.write(b"\nINFO last line\n")
        result = subprocess.run([BINARY, "-n", "1", self.path], capture_output=True, timeout=TIMEOUT, check=True)
        self.assertEqual(result.stdout, b"INFO last line\n")


if __name__ == "__main__":
    unittest.main()
