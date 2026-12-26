"""Audit and reduce the follow-up study to anonymous, reproducible summary tables."""

from __future__ import annotations

import json
import math
import os
import statistics
import sys
from collections import defaultdict
from pathlib import Path

mean = statistics.fmean


def ratio(rows, num, den):
    return sum(x[num] for x in rows) / sum(x[den] for x in rows)


def delta(x, y):
    d = [a - b for a, b in zip(x, y, strict=True)]
    return [mean(d), 1.96 * statistics.stdev(d) / math.sqrt(len(d))]


def influence(rows, num, den):
    mu = ratio(rows, num, den)
    size = mean(r[den] for r in rows)
    return [mu + (r[num] - mu * r[den]) / size for r in rows]


def aggregate(raw):
    runs = defaultdict(list)
    timings = defaultdict(list)
    snap = defaultdict(list)
    with raw.open() as f:
        for line in f:
            kind, *row = json.loads(line)
            if kind == "run":
                n, i, p, sec, data = row
                key = n, p, sec
                assert (
                    len(runs[key]) == i
                    and n * 27 == data["den"]
                    and n * 28 == data["total"]
                )
                assert data["waiting"] + data["done"] == data["total"]
                assert data["hardLate"] <= data["late"] <= data["den"]
                assert data["hardLate"] <= data["hard"] and data["workMins"] <= sec / 15
                runs[key].append(data)
            elif kind == "focus":
                n, layout, i, gap, p, gain, seconds, picks, warn, mode, bounded = row
                key = n, layout, gap, p
                assert (
                    len(snap[key]) == i
                    and seconds <= 840
                    and gain <= n
                    and picks <= math.ceil(0.6 * n)
                )
                snap[key].append([gain, seconds, picks, warn, mode, bounded])
            elif kind == "time":
                name, i, j, nom, actual, middle, reserve = row
                assert len(timings[name]) == i * 80 + j
                if j == 0:
                    ratios = []

                def estimate(k, j=j, nom=nom, ratios=ratios):
                    if j < 5:
                        return nom
                    a = sorted(ratios[-k:])
                    r = (
                        statistics.median(a)
                        if k == 15
                        else a[math.ceil(len(a) * 0.75) - 1]
                    )
                    return math.ceil(nom * min(3, max(0.5, r)))

                assert middle == estimate(15) and reserve == estimate(31)
                ratios.append(actual / nom)
                timings[name].append((actual, nom, middle, reserve))
            else:
                raise AssertionError()
    assert len(runs) == 30 and all(len(r) == 100 for r in runs.values())
    assert len(snap) == 72 and all(len(r) == 200 for r in snap.values())
    assert len(timings) == 6 and all(len(r) == 16000 for r in timings.values())
    output = {"runs": [], "focus": [], "timing": []}
    for (rate, p, b), rows in sorted(runs.items()):
        r = {"rate": rate, "policy": p, "seconds": b, "rep": len(rows)}
        for k in (
            "waiting",
            "finished",
            "maxHours",
            "workMins",
            "swaps",
            "open",
            "mode",
            "flags",
        ):
            r[k] = mean(x[k] for x in rows)
        r["worst"] = max(x["maxHours"] for x in rows)
        for num, den in [
            ("late", "den"),
            ("hardLate", "hard"),
            ("deadlineMiss", "deadlineCount"),
        ]:
            r[num] = ratio(rows, num, den)
            r[num + "_events"] = sum(x[num] for x in rows)
            r[den] = sum(x[den] for x in rows)
            if p == "steady" and b == 840:
                for control in ["joint", "fifo"]:
                    r[num + "_vs_" + control] = delta(
                        influence(rows, num, den),
                        influence(runs[rate, control, 840], num, den),
                    )
        output["runs"].append(r)
    for (n, structure, gap, p), rows in sorted(snap.items()):
        r = {"n": n, "layout": structure, "gap": gap, "policy": p, "rep": len(rows)}
        for i, k in enumerate(
            ["gains", "seconds", "answered", "warnings", "backlog", "bounded"]
        ):
            r[k] = mean(x[i] for x in rows)
        for control in ["fifo", "joint"]:
            r["vs_" + control] = delta(
                [x[0] for x in rows], [x[0] for x in snap[n, structure, gap, control]]
            )
        output["focus"].append(r)
    for scenario, rows in timings.items():
        for i, policy in enumerate(["base", "typical", "reserve"], 1):
            errors = [row[i] - row[0] for row in rows]
            output["timing"].append(
                {
                    "scenario": scenario,
                    "policy": policy,
                    "n": len(errors),
                    "under": mean(x < 0 for x in errors),
                    "mae": mean(abs(x) for x in errors),
                    "bias": mean(errors),
                }
            )
    return output


def main():
    if not __debug__:
        raise SystemExit("Assertions must be enabled")
    os.umask(0o077)
    d = aggregate(Path(sys.argv[1]))
    with Path(sys.argv[2]).open("x") as f:
        json.dump(d, f, indent=1, sort_keys=True, allow_nan=False)
        f.write("\n")
    print(
        "Checked 3000 rolling workloads, 14400 snapshot decisions, 96000 forecasts per method."
    )


if __name__ == "__main__":
    main()
