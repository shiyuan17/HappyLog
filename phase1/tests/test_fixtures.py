"""Sanity checks for handcrafted examples. No production parsing is assumed."""

import json
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from xml.etree import ElementTree

from generate import MARKER, generate

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"
ORACLE = json.loads((FIXTURES / "expected.json").read_text(encoding="utf-8"))


def timestamp(name, text):
    if name == "java.txt":
        return datetime.fromisoformat(text.split()[0])
    return datetime.strptime(text.split("|")[0], "%H:%M:%S.%f")


class FixtureChecks(unittest.TestCase):
    def test_line_numbers_and_intervals(self):
        for name, spec in ORACLE.items():
            if name == "scope":
                continue
            lines = (FIXTURES / name).read_text(encoding="utf-8").splitlines()
            self.assertEqual(len(lines), spec["lines"], name)
            for pair in spec.get("calls", []):
                diff = timestamp(name, lines[pair["end"] - 1]) - timestamp(
                    name, lines[pair["begin"] - 1]
                )
                self.assertEqual(round(diff.total_seconds() * 1000), pair["ms"])

    def test_structured_cases(self):
        bad = []
        for number, line in enumerate(
            (FIXTURES / "dotnet.jsonl").read_text(encoding="utf-8").splitlines(), 1
        ):
            try:
                fields = json.loads(line)["Properties"]
            except json.JSONDecodeError:
                bad.append(number)
            else:
                self.assertEqual(
                    fields.get("ElapsedMilliseconds"),
                    ORACLE["dotnet.jsonl"]["ms_by_line"][str(number)],
                )
        self.assertEqual(bad, ORACLE["dotnet.jsonl"]["malformed"])
        tree = ElementTree.parse(FIXTURES / "windows.xml")
        self.assertEqual(
            [int(e.text) for e in tree.findall(".//{*}EventRecordID")],
            ORACLE["windows.xml"]["record_ids"],
        )

    def test_generated_data(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "set"
            generate(path, "smoke", "mixed")
            docs = sorted(path.glob("*.jsonl"))
            self.assertEqual(len(docs), 2)
            for f in docs:
                with f.open("rb") as stream:
                    for number, line in enumerate(stream):
                        self.assertEqual(len(line), [400, 600][number % 2])
                        self.assertEqual(json.loads(line)["trace"], f"{f.stem}-{number:09d}")
            self.assertIn(MARKER, docs[-1].read_bytes().splitlines()[-1])
            with self.assertRaises(FileExistsError):
                generate(path, "smoke", "mixed")
