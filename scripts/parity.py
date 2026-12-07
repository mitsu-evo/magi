"""Computes expected parity results with the real Python implementation.

Reads scripts/parity-fixtures.json, runs magi-mcp/server.py's
`_extract_json` and `_load_env_file` on every case, prints one JSON object:
  {"extract": [...], "envfile": [{...}, ...]}

Results are compared against the TS dist by scripts/parity.mjs.
"""

import json
import os
import sys
import tempfile
from pathlib import Path
from unittest import mock

sys.stdout.reconfigure(encoding="utf-8")  # Windows default is cp932

sys.path.insert(0, r"C:\AI\magi-mcp")
import server  # noqa: E402


def main() -> None:
    fixtures_path = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent / "parity-fixtures.json"
    fixtures = json.loads(fixtures_path.read_text(encoding="utf-8"))

    out: dict = {"extract": [], "envfile": []}

    for case in fixtures["extract"]:
        out["extract"].append(server._extract_json(case["text"]))

    for case in fixtures["envfile"]:
        data = case["content"].encode("utf-8")
        if case.get("bom"):
            data = b"\xef\xbb\xbf" + data
        fd, path = tempfile.mkstemp(suffix=".env")
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        env: dict = {}
        with mock.patch("os.environ", env):
            server._load_env_file(Path(path))
        os.unlink(path)
        out["envfile"].append(env)

    json.dump(out, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()
