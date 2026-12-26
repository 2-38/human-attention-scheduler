"""Audit the second pass with untouched instances and independent exact binary optimization."""

import json
import os
import sys
from collections import defaultdict
from pathlib import Path
from statistics import fmean

from oracle import exact
from study import rescore


def compare(source):
    results = defaultdict(list)
    for line in source:
        r = json.loads(line)
        n, i, s, prefix = (r[k] for k in ["n", "i", "s", "prefix"])
        assert len(s["jobs"]) == n and n in (50, 100) and len(results[n]) == i
        best = exact(s, 840, prefix)
        before, after = r["first"], r["second"]
        scores = []
        for selected in [before, after]:
            assert selected["ids"][: len(prefix)] == prefix
            score = rescore(s, selected["ids"], 840)
            assert all(score[k] == selected[k] for k in ("gains", "spent", "risk"))
            assert score["gains"] <= best
            if not selected["bounded"]:
                assert score["gains"] == best
            used = set(selected["ids"])
            ages = sum(s["now"] - q["issued"] for q in s["cards"] if q["id"] in used)
            scores.append((score["gains"], len(used), ages, -score["spent"]))
        assert scores[1] >= scores[0]
        results[n].append({"first": before, "second": after, "best": best})
    assert sorted(results) == [50, 100]
    output = []
    for n, rows in sorted(results.items()):
        assert len(rows) == 200
        o = {"agents": n, "n": len(rows), "optimal": sum(v["best"] for v in rows)}
        for k in ["first", "second"]:
            gaps = [v["best"] - v[k]["gains"] for v in rows]
            o[k] = {
                "total": sum(v[k]["gains"] for v in rows),
                "verified": gaps.count(0),
                "largest_gap": max(gaps),
                "bounded": sum(v[k]["bounded"] for v in rows),
                "mean_seconds": fmean(v[k]["spent"] for v in rows),
                "warnings": sum(v[k]["risk"] for v in rows),
            }
        output.append(o)
    return output


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Assertions must be enabled")
    os.umask(0o077)
    with Path(sys.argv[1]).open() as f:
        rows = compare(f)
    with Path(sys.argv[2]).open("x") as out:
        json.dump(rows, out, sort_keys=True, indent=1)
        out.write("\n")
    print("Recomputed the joint optimization with 400 independent reference solutions.")
