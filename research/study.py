"""Independently re-score Node results; compare against a Python heuristic baseline."""

from __future__ import annotations

import argparse
import csv
import itertools
import json
import math
import os
import statistics as stats
from collections import Counter, defaultdict
from pathlib import Path

from scheduler import Request, Window, choose

POLICIES = ("fifo", "density", "joint", "heuristic")
H = 3600


def heuristic_cards(s, budget, prefix):
    by = {c["id"]: c for c in s["cards"]}
    spent = 0
    topic = None
    selected = []
    for ident in prefix:
        c = by[ident]
        spent += c["seconds"] + 30 * (topic is not None and topic != c["topic"])
        topic = c["topic"]
        selected.append(ident)
    t = s["now"]
    available = [
        c
        for c in s["cards"]
        if c["id"] not in selected
        and c["issued"] > t - 24 * H
        and c.get("due", math.inf) > t + 3 * H + c["seconds"]
        and c["seconds"] <= budget - spent
    ]
    possible = set(selected) | {c["id"] for c in available}
    counts = Counter(
        x for j in s["jobs"] if possible.issuperset(j["needs"]) for x in j["needs"]
    )
    ready = [
        Request(i, c["issued"], max(1, counts[c["id"]]), c["seconds"], c["topic"])
        for i, c in enumerate(available)
    ]
    later = tuple((t + offset * H, t + offset * H + budget) for offset in (3, 6, 9, 24))
    while ready and spent < budget:
        result = choose(ready, Window(t + spent, t + budget, later, topic, 30, 1))
        if result.key is None:
            break
        card = available[result.key]
        topic = card["topic"]
        selected.append(card["id"])
        spent += result.seconds
        ready = [q for q in ready if q.key != result.key]
    return selected


def rescore(s, ids, budget):
    picked = set(ids)
    assert len(picked) == len(ids)
    by = {c["id"]: c for c in s["cards"]}
    tags = [by[k]["topic"] for k in ids]
    switches = sum(a != b for a, b in itertools.pairwise(tags))
    used = sum(by[k]["seconds"] for k in ids) + 30 * switches
    assert used <= budget
    cleared = sum(picked.issuperset(j["needs"]) for j in s["jobs"])
    stale = sum(
        c["id"] not in picked and c["issued"] <= s["now"] - 24 * H for c in s["cards"]
    )
    risk = {
        c["id"]
        for c in s["cards"]
        if c.get("due", math.inf) <= s["now"] + 3 * H + c["seconds"]
        or c["issued"] <= s["now"] - 24 * H
    }
    warn = len(risk - picked)
    now = s["now"]
    last = None
    for ident in ids:
        card = by[ident]
        now += 30 * int(last is not None and last != card["topic"]) + card["seconds"]
        if now > card.get("due", math.inf):
            warn += 1
        last = card["topic"]
    return {
        "gains": cleared,
        "answered": len(ids),
        "spent": used,
        "changes": switches,
        "risk": warn,
        "aged_left": stale,
        "hard": sum(by[k]["seconds"] == 180 for k in ids),
    }


def check_prefix(s, budget):
    t = s["now"]

    def group(c):
        if c.get("due", math.inf) <= t + 3 * H + c["seconds"]:
            return 1
        if c["issued"] <= t - 24 * H:
            return 2
        return 3

    prev = None
    p = []
    for c in sorted(
        s["cards"],
        key=lambda c: (
            group(c),
            c.get("due", math.inf) if group(c) == 1 else math.inf,
            c["issued"],
            c["id"],
        ),
    ):
        if group(c) == 3:
            break
        cost = c["seconds"] + 30 * int(prev is not None and prev != c["topic"])
        if cost <= budget:
            budget -= cost
            prev = c["topic"]
            p.append(c["id"])
    return p


def mean(rows, k):
    return stats.fmean(x[k] for x in rows)


def pack(rows):
    return {k: mean(rows, k) for k in rows[0]}


def paired(x, y, key):
    d = [a[key] - b[key] for a, b in zip(x, y, strict=True)]
    mu = stats.fmean(d)
    half = 1.96 * stats.stdev(d) / math.sqrt(len(d)) if len(d) > 1 else None
    return {
        "delta": mu,
        "half": half,
        "win": sum(i > 0 for i in d),
        "tie": d.count(0),
        "loss": sum(i < 0 for i in d),
    }


def evaluate(input_path, folder, small=False):
    if not __debug__:
        raise SystemExit("Requires assertions")
    grid = defaultdict(lambda: defaultdict(list))
    stream = defaultdict(lambda: defaultdict(list))
    calib = defaultdict(list)
    records = []
    long = []
    check = set()
    with input_path.open() as f:
        for line in f:
            kind, *parts = json.loads(line)
            k = (kind, *parts[: (3 if kind == "slot" else 2)])
            assert k not in check
            check.add(k)
            if kind == "slot":
                n, layout, i, s, both = parts
                assert len(s["jobs"]) == n
                for budget, prefix, plans in both:
                    assert prefix == check_prefix(s, budget)
                    ids4 = heuristic_cards(s, budget, prefix)
                    plans.append(["heuristic", ids4, None, None, None, False])
                    cell = (n, layout, budget)
                    assert [a[0] for a in plans] == list(POLICIES)
                    for p, ids, count, used, risk, bounded in plans:
                        row = rescore(s, ids, budget)
                        if p != "heuristic":
                            assert (row["gains"], row["spent"], row["risk"]) == (
                                count,
                                used,
                                risk,
                            )
                        assert ids[: len(prefix)] == prefix
                        assert len(grid[cell][p]) == i
                        row["bounded"] = int(bounded)
                        grid[cell][p].append(row)
                        records.append(
                            dict(
                                n=n,
                                layout=layout,
                                budget=budget,
                                trial=i,
                                policy=p,
                                **row,
                            )
                        )
            elif kind == "stream":
                rate, i, seq = parts
                for p, vals in seq:
                    assert len(stream[rate][p]) == i
                    assert vals["total"] == rate * 28 and vals["den"] == rate * 27
                    assert (
                        vals["waiting"] + vals["done"] == rate * 28
                        and vals["late"] <= vals["den"]
                        and vals["hardLate"] <= vals["hard"]
                    )
                    assert vals["workMins"] <= 56 and vals["finished"] <= rate * 28
                    stream[rate][p].append(vals)
                    long.append(dict(rate=rate, trial=i, policy=p, **vals))
            elif kind == "calibration":
                name, i, rows = parts
                assert len(rows) == 80 and len(calib[name]) == i * 80
                for j, (nom, planned, actual, prior) in enumerate(rows):
                    assert prior == min(j, 31)
                    sorted_ratios = sorted(
                        a / n for n, _, a, _ in rows[max(j - 31, 0) : j]
                    )
                    ratio = sorted_ratios[(3 * prior - 1) // 4] if prior >= 5 else 1
                    assert math.ceil(nom * min(3, max(0.5, ratio))) == planned
                    calib[name].append((nom, planned, actual))
            else:
                raise ValueError("unknown scenario")
    assert len(grid) == 24 and len(stream) == 4 and len(calib) == 4
    a = 2 if small else 200
    assert len(records) == 24 * a * 4 and len(long) == 4 * (1 if small else 60) * 3
    assert all(len(v) == 80 * (2 if small else 100) for v in calib.values())
    result = {"slots": [], "stream": [], "calibration": []}
    for (n, layout, budget), rows in sorted(grid.items()):
        assert all(len(v) == a for v in rows.values())
        point = {
            "n": n,
            "layout": layout,
            "seconds": budget,
            "reps": a,
            "policies": {p: pack(v) for p, v in rows.items()},
            "effect": {
                p: paired(rows["joint"], v, "gains")
                for p, v in rows.items()
                if p != "joint"
            },
        }
        result["slots"].append(point)
    for rate, runs in sorted(stream.items()):
        for p, rows in runs.items():
            data = pack(rows)
            result["stream"].append(
                {
                    "rate": rate,
                    "policy": p,
                    "reps": len(rows),
                    **data,
                    "lateFraction": data["late"] / data["den"],
                    "lateHardFraction": data["hardLate"] / data["hard"]
                    if data["hard"]
                    else None,
                    "worst": max(r["maxHours"] for r in rows),
                }
            )
    for name, rows in sorted(calib.items()):
        for ix, p in enumerate(["plain", "calibrated"]):
            errors = [r[ix] - r[2] for r in rows]
            result["calibration"].append(
                {
                    "scenario": name,
                    "policy": p,
                    "n": len(rows),
                    "abs": stats.fmean(abs(e) for e in errors),
                    "bias": stats.fmean(errors),
                    "under": sum(e < 0 for e in errors) / len(rows),
                }
            )
    folder.mkdir(mode=0o700)
    for name, values in [("slots", records), ("long", long)]:
        with (folder / (name + ".csv")).open("x") as f:
            writer = csv.DictWriter(f, fieldnames=list(values[0]))
            writer.writeheader()
            writer.writerows(values)
    (folder / "summary.json").write_text(
        json.dumps(result, sort_keys=True, indent=1, allow_nan=False) + "\n"
    )
    print(
        "Verified",
        len(records),
        "slot plans,",
        len(long),
        "rolling workloads and",
        sum(map(len, calib.values())),
        "timed mock decisions.",
    )


def main():
    os.umask(0o077)
    p = argparse.ArgumentParser()
    p.add_argument("input", type=Path)
    p.add_argument("output", type=Path)
    p.add_argument("--small", action="store_true")
    a = p.parse_args()
    evaluate(a.input, a.output, a.small)


if __name__ == "__main__":
    main()
