"""Extra engineering check only. Requires SciPy, never imported by the end-user app."""

import collections
import csv
import json
import os
import sys
import warnings
from pathlib import Path

import numpy as np
from scipy.optimize import Bounds, LinearConstraint, milp


def exact(s, seconds, prefix):
    cards = {c["id"]: c for c in s["cards"]}
    prev = None
    for x in prefix:
        c = cards[x]
        seconds -= c["seconds"] + 30 * (prev is not None and prev != c["topic"])
        prev = c["topic"]
    available = {
        c["id"]: c
        for c in cards.values()
        if c["issued"] > s["now"] - 86400
        and c.get("due", float("inf")) > s["now"] + 10800 + c["seconds"]
        and c["seconds"] <= seconds
    }
    rem = [set(j["needs"]) - set(prefix) for j in s["jobs"]]
    secured = rem.count(set())
    rem = [y for y in rem if y and y <= available.keys()]
    if not rem:
        return secured
    clusters = collections.Counter(frozenset(x) for x in rem)
    topics = sorted({c["topic"] for c in available.values()} - {prev})
    # Binary card, activated-topic, and fully cleared agent-group variables.
    m = len(available)
    g = len(clusters)
    n = m + len(topics) + g
    qi = {x: i for i, x in enumerate(available)}
    ti = {x: i + m for i, x in enumerate(topics)}
    w = np.zeros(n)
    w[-g:] = [-t for t in clusters.values()]
    row = np.zeros(n)
    for j, c in enumerate(available.values()):
        row[j] = c["seconds"]
    row[m : m + len(topics)] = 30
    lhs = [row]
    rhs = [seconds + 30 * (prev is None)]
    for x, c in available.items():
        if c["topic"] == prev:
            continue
        row = np.zeros(n)
        row[qi[x]] = 1
        row[ti[c["topic"]]] = -1
        lhs.append(row)
        rhs.append(0)
    for j, group in enumerate(clusters):
        for x in group:
            row = np.zeros(n)
            row[n - g + j] = 1
            row[qi[x]] = -1
            lhs.append(row)
            rhs.append(0)
    with warnings.catch_warnings():
        warnings.filterwarnings("ignore", message="Unrecognized options.*")
        r = milp(
            w,
            integrality=np.ones(n),
            bounds=Bounds(0, 1),
            constraints=LinearConstraint(np.array(lhs), -np.inf, rhs),
            options={
                "time_limit": 10.0,
                "mip_rel_gap": 0.0,
                "threads": 1,
                "random_seed": 3,
            },
        )
    if not r.success or r.mip_gap > 1e-6:
        raise ArithmeticError("unverified optimality")
    chosen = set(prefix) | {x for x, i in qi.items() if r.x[i] > 0.5}
    val = sum(set(j["needs"]) <= chosen for j in s["jobs"])
    assert val == secured - round(r.fun)
    return val


def verify(raw, output):
    if not __debug__:
        raise SystemExit("Assertions must be enabled")
    os.umask(0o077)
    rows = []
    with Path(raw).open() as f:
        for line in f:
            obj = json.loads(line)
            if obj[:3] != ["slot", 50, "linked"]:
                continue
            _, _, _, i, s, plans = obj
            budget, prefix, methods = next(p for p in plans if p[0] == 840)
            best = exact(s, budget, prefix)
            version = next(row for row in methods if row[0] == "joint")
            actual = version[2]
            assert actual <= best
            if not version[-1]:
                assert best == actual
            rows.append([i, actual, best, best - actual, int(version[-1])])
    assert len(rows) == 200
    with Path(output).open("x") as f:
        w = csv.writer(f)
        w.writerow(["trial", "joint", "maximum", "gap", "bounded"])
        w.writerows(rows)
    print(
        "Verified 200 joint plans against an independent optimum",
        sum(x[1] for x in rows),
        sum(x[2] for x in rows),
        collections.Counter(r[3] for r in rows),
    )


if __name__ == "__main__":
    verify(*sys.argv[1:])
