"""Build the minimal static evidence packet for the offline inbox."""

import csv
import json
import os
import sys
from collections import defaultdict
from pathlib import Path


def audit_gaps(path):
    groups = defaultdict(list)
    sets = defaultdict(set)
    with path.open() as f:
        for line in f:
            row = json.loads(line)
            assert (
                row["continuousMiss"]
                <= row["impossible"]
                <= row["miss"]
                <= row["deadlines"]
            )
            assert row["zeroMiss"] <= row["impossible"]
            assert row["dayMiss"] <= row["day"] <= row["deadlines"]
            assert row["den"] == row["rate"] * 27
            groups[row["hours"]].append(row)
            sets[row["rate"], row["i"]].add((row["deadlines"], row["day"]))
    assert (
        len(groups) == 4
        and len(sets) == 400
        and all(len(z) == 1 for z in sets.values())
    )
    out = []
    for hours, rows in groups.items():
        assert len({(r["i"], r["rate"]) for r in rows}) == len(rows) == 400
        out.append(
            {
                "hours": hours,
                **{
                    k: sum(r[k] for r in rows)
                    for k in (
                        "miss",
                        "deadlines",
                        "impossible",
                        "continuousMiss",
                        "zeroMiss",
                        "day",
                        "dayMiss",
                    )
                },
            }
        )
    return out


def compose(path):
    def read(name):
        return json.loads((path / name).read_text())

    val = read("validation.json")
    revised = read("reserve.json")
    frontier = read("frontier.json")
    assert [r["agents"] for r in frontier] == [50, 100]
    for r in frontier:
        assert (
            r["n"] == 200
            and r["first"]["total"] <= r["second"]["total"] <= r["optimal"]
        )
        assert r["second"]["verified"] <= r["n"]
    balance = read("budget.json")
    assert len(balance) == len(revised) == 48
    day = []
    for r in revised:
        day.append(
            {
                **{key: r[key] for key in ["rate", "pattern", "profile"]},
                **{
                    mode: {
                        key: round(r[mode][key], 7)
                        for key in [
                            "late",
                            "pmLate",
                            "hardLate",
                            "deadlineMiss",
                            "over",
                            "spend",
                            "first",
                            "last",
                            "waiting",
                            "peak",
                        ]
                    }
                    for mode in ["fixed", "flex", "guard"]
                },
            }
        )
    a = read("analysis/summary.json")
    with (path / "oracle.csv").open() as f:
        oracle = list(csv.DictReader(f))
    assert len(oracle) == 200 and all(
        int(r["maximum"]) - int(r["joint"]) == int(r["gap"]) for r in oracle
    )
    optimum = {
        "same": sum(int(r["gap"]) == 0 for r in oracle),
        "n": len(oracle),
        "joint": sum(int(r["joint"]) for r in oracle),
        "maximum": sum(int(r["maximum"]) for r in oracle),
    }
    slots = []
    for r in a["slots"]:
        base = r["policies"]
        slots.append(
            {
                "n": r["n"],
                "layout": r["layout"],
                "seconds": r["seconds"],
                "reps": r["reps"],
                **{k: v["gains"] for k, v in base.items()},
                "bounded": base["joint"]["bounded"],
            }
        )
        if (r["n"], r["layout"], r["seconds"]) == (50, "linked", 840):
            assert round(base["joint"]["gains"] * 200) == optimum["joint"]
    tests = [
        {
            k: s[k]
            for k in [
                "rate",
                "policy",
                "seconds",
                "rep",
                "waiting",
                "workMins",
                "late",
                "hardLate",
                "late_events",
                "den",
                "hardLate_events",
                "hard",
                "maxHours",
                "worst",
            ]
        }
        for s in val["runs"]
    ]
    focus = [
        {
            k: r[k]
            for k in [
                "n",
                "layout",
                "gap",
                "policy",
                "gains",
                "answered",
                "warnings",
                "bounded",
            ]
        }
        for r in val["focus"]
    ]
    packet = {
        "v": 1,
        "daily": day,
        "frontier": frontier,
        "slots": slots,
        "runs": tests,
        "focus": focus,
        "time": val["timing"],
        "gaps": audit_gaps(path / "deadlines.jsonl"),
        "oracle": optimum,
    }
    return packet


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Assertions must be enabled")
    os.umask(0o077)
    data = compose(Path(sys.argv[1]))
    with Path(sys.argv[2]).open("x") as f:
        json.dump(data, f, sort_keys=True, separators=(",", ":"), allow_nan=False)
