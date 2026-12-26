"""Cross-check the daily debit experiment and show paired trial uncertainty."""

import json
import math
import os
import sys
from collections import defaultdict
from pathlib import Path
from statistics import fmean, stdev

DAYS = 28
PAIRS = {
    "late": "den",
    "hardLate": "hard",
    "pmLate": "pm",
    "deadlineMiss": "deadlineCount",
    "over": "possible",
}
MODES = ["original", "day", "wide", "three"]


def summarize(rows):
    impacts = {}
    data = {}
    for key, den in PAIRS.items():
        total = sum(r[den] for r in rows)
        num = sum(r[key] for r in rows)
        value = num / total
        data[key] = value
        data[key + "_n"] = num
        data[den] = total
        impacts[key] = [
            value + (r[key] - value * r[den]) * len(rows) / total for r in rows
        ]
    for key in ("waiting", "spend", "first", "last", "open"):
        scale = 1 if key == "waiting" else (DAYS if key == "open" else 60 * DAYS)
        impacts[key] = [r[key] / scale for r in rows]
        data[key] = fmean(impacts[key])
    data["peak"] = max(r["peak"] for r in rows) / 60
    data["maxDay"] = max(r["maxDay"] for r in rows) / 60
    return data, impacts


def paired_change(v, w):
    out = {}
    for key in v:
        diffs = [x - y for x, y in zip(w[key], v[key], strict=True)]
        out[key] = [fmean(diffs), 1.96 * stdev(diffs) / math.sqrt(len(diffs))]
    return out


def analyze(path, guarded=False):
    rows = defaultdict(dict)
    meta = defaultdict(set)
    for line in path.open():
        row = json.loads(line)
        n, p, g, i, flex = (row[k] for k in ("rate", "profile", "pattern", "i", "flex"))
        assert type(flex) is bool or (guarded and flex == "guard")
        assert (
            n in (20, 32, 36, 48)
            and p in ("uniform", "cluster", "evening")
            and g in MODES
            and 0 <= i < 100
        )
        k = n, p, g, flex
        assert i not in rows[k]
        rows[k][i] = row
        assert row["den"] == n * 27
        meta[n, p, i].add(tuple(row[x] for x in ("den", "hard", "pm", "deadlineCount")))
        for num, den in PAIRS.items():
            assert 0 <= row[num] <= row[den]
        assert row["hardLate"] <= row["late"] and row["pmLate"] <= row["late"]
        assert 0 <= row["waiting"] <= n * DAYS
        cnt = 3 if g == "three" else 4
        assert (
            row["possible"] == DAYS * cnt
            and row["over"] <= row["open"] <= row["possible"]
        )
        assert row["peak"] <= (1680 if flex else 3360 / cnt)
        assert row["maxDay"] <= 3360 and row["maxDay"] <= cnt * row["peak"]
        assert row["first"] + row["last"] <= row["spend"] <= DAYS * row["maxDay"]
        assert row["spend"] <= row["peak"] * row["open"]
        if not flex:
            assert not row["over"]
    assert (
        len(rows) == (144 if guarded else 96)
        and len(meta) == 1200
        and all(len(v) == 1 for v in meta.values())
    )
    results = []
    for (n, p, g, flex), d in sorted(rows.items(), key=lambda x: x[0][:3]):
        if flex:
            continue
        a, b = [
            [rows[n, p, g, state][i] for i in range(100)] for state in (False, True)
        ]
        assert len(d) == 100
        fixed, v = summarize(a)
        flexed, w = summarize(b)
        paired = {}
        for key in v:
            diffs = [x - y for x, y in zip(w[key], v[key], strict=True)]
            delta = flexed[key] - fixed[key]
            assert abs(fmean(diffs) - delta) < 1e-11
            paired[key] = [delta, 1.96 * stdev(diffs) / math.sqrt(len(diffs))]
        results.append(
            {
                "profile": p,
                "rate": n,
                "pattern": g,
                "reps": 100,
                "fixed": fixed,
                "flex": flexed,
                "paired": paired,
            }
        )
        if guarded:
            guard, z = summarize([rows[n, p, g, "guard"][i] for i in range(100)])
            results[-1].update(
                guard=guard,
                guard_vs_flex=paired_change(w, z),
                guard_vs_fixed=paired_change(v, z),
            )
            if g == "day":
                for label, state, x in (
                    ("fixed", False, v),
                    ("flex", True, w),
                    ("guard", "guard", z),
                ):
                    _, three = summarize(
                        [rows[n, p, "three", state][i] for i in range(100)]
                    )
                    results[-1]["three_vs_day_" + label] = paired_change(x, three)
    return results


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Assertions must be enabled")
    os.umask(0o077)
    guarded = sys.argv[3:] == ["--reserve"]
    rows = analyze(Path(sys.argv[1]), guarded)
    with Path(sys.argv[2]).open("x") as dest:
        json.dump(rows, dest, sort_keys=True, allow_nan=False, separators=(",", ":"))
        dest.write("\n")
    print(
        "Audited 14,400 daily budget simulations with an evening reserve."
        if guarded
        else "Audited 9,600 daily budget simulations and 4,800 matched comparisons."
    )
