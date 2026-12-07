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

    # --- veto/review: mirror of the inline logic in server.py magi_veto/magi_review ---
    vote_values = ("APPROVE", "REJECT", "ABSTAIN")

    def normalize(parsed):
        parsed = parsed or {}
        vote = parsed.get("vote") if parsed.get("vote") in vote_values else "ABSTAIN"
        return {"vote": vote, "reason": parsed.get("reason", "")}

    def verdict(votes):
        if votes["BALTHASAR"]["vote"] == "REJECT":
            return "REJECT (BALTHASAR veto)"
        counts = {"APPROVE": 0, "REJECT": 0}
        for v in votes.values():
            if v["vote"] in counts:
                counts[v["vote"]] += 1
        if counts["APPROVE"] >= 2:
            return "APPROVE"
        if counts["REJECT"] >= 2:
            return "REJECT"
        return "DEADLOCK"

    def review_aggregate(units):
        all_findings = [f for r in units for f in r.get("findings", [])]
        critical = any(r.get("overall") == "critical" for r in units)
        return {
            "overall": "critical" if critical else ("issues" if all_findings else "ok"),
            "total_findings": len(all_findings),
        }

    out["vetoNormalize"] = [normalize(case["parsed"]) for case in fixtures["vetoNormalize"]]
    out["veto"] = [verdict(case["votes"]) for case in fixtures["veto"]]
    out["review"] = [review_aggregate(case["units"]) for case in fixtures["review"]]

    json.dump(out, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()
