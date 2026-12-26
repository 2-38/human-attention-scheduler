# Reproduce the synthetic comparisons

All queues are generated locally from deterministic seeds. No account, private log, online service or model is required. The browser uses the compact [summary](summary.json). The planner itself runs on Node.js with zero runtime packages. The independent reference solver needs Python, NumPy and SciPy.

From the repository root with Node.js 22+ and Python 3.12 available, use a fresh output directory. The reference build used Node.js 26.15.1 and Python 3.12.13.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r research/requirements.txt
.venv/bin/python -B research/reproduce.py out --workers 4 --verify
```

The runner writes full trial rows, aggregate tables and checksums. It refuses to overwrite an existing directory. Verify compares the generated dashboard packet byte for byte with the committed packet. The timings printed during refinement are local diagnostics and excluded from the comparison. For a fast smoke test, run `node research/study.mjs slots streams calibration --small`.

## What the experiments measure

| Entry | Question | Design |
| --- | --- | --- |
| [study](study.mjs) | How many complete dependency sets fit now? | 10, 30, 50 or 100 agents, three dependency patterns, two time budgets, 200 paired instances per cell. A Python heuristic supplies a fourth comparator. |
| [holdout](holdout.mjs) | Does protecting old work help across multiple days? | 3,000 28-day runs, 14,400 single-opening plans and 96,000 forecasts per timing method. |
| [gaps](gaps.mjs) | Would a request miss its deadline even without competition? | 1,600 trials with four daily opening patterns and six-hour deadlines. |
| [balance](balance.mjs) | Can unused minutes move between openings? | 9,600 runs followed by 14,400 independent runs with a final-session reserve. Each day has a 56-minute cap. |
| [refine](refine.mjs) | How close is the second search to the maximum? | 400 new linked queues at 50 and 100 agents. One 14-minute opening, three hours until next time. |

In the linked benchmark, each agent needs one or more cards. A binary program independently maximizes the count of fully covered agents after the same protected prefix. It accounts for the topics already paid for and the remaining budget. It checks the primary objective. Secondary tie breaks have separate exhaustive small-graph tests.

| Agents | Trials | First pass at maximum | Second pass at maximum | Largest remaining gap |
| ---: | ---: | ---: | ---: | ---: |
| 50 | 200 | 90 | 200 | 0 |
| 100 | 200 | 94 | 199 | 1 |

The first pass was also checked during development on a separate 200 queues. The table above excludes those queues. The planner labels truncated searches as bounded even when an independent solver later agrees with them.

The rolling workloads draw service times of 45, 90 or 180 seconds with probabilities 40%, 40% and 20%. Topic changes cost 30 seconds. About 4% of requests have explicit six-hour deadlines. Only questions already present at an opening are selected. Count a 24-hour miss when a question arriving strictly before the last 24 hours remains unanswered after a full day. Unanswered questions stay in that denominator. Deadline checks use the distinct subset with observable deadlines.

The evening comparison illustrates a tradeoff. With 36 arrivals per day and 80% of arrival probability concentrated between 18:45 and 19:30, protecting 14 minutes at the last opening reduced six-hour misses from 9.20% to 8.34% relative to flexible allocation, while the all-request 24-hour miss rate rose from 8.88% to 11.30%. The four openings were 10:46, 13:46, 16:46 and 19:46. These numbers depend on the generated arrivals, exact service costs and the simulated work graph. They cannot establish human productivity, real deadlines met, or a universal schedule.
