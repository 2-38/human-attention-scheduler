"""Pick one question from an offline snapshot. No dependency on an agent platform."""

from __future__ import annotations

import json
import math
import sys
from dataclasses import asdict, dataclass

HOUR = 3600
DAY = 24 * HOUR
POLICIES = (
    "fifo",
    "most_agents",
    "rescue_6h",
    "rescue_12h",
    "rescue_24h",
    "efficient",
    "topic",
    "adaptive",
)
THRESHOLDS = {"rescue_6h": 6 * HOUR, "rescue_12h": 12 * HOUR, "rescue_24h": DAY}


@dataclass(frozen=True)
class Request:
    key: int
    arrival: float
    agents: int
    estimate: float
    topic: str


@dataclass(frozen=True)
class Window:
    now: float
    end: float
    later: tuple[tuple[float, float], ...] = ()
    current: str | None = None
    switch_seconds: float = 0
    multiplier: float = 1


@dataclass(frozen=True)
class Decision:
    key: int | None
    reason: str
    seconds: float = 0
    eligible: int = 0
    pressure: float | None = None
    protected: int = 0


def _number(x):
    return type(x) in (int, float) and math.isfinite(x)


def _validate(queue, window):
    w = window
    if not (
        _number(w.now)
        and _number(w.end)
        and w.now <= w.end
        and _number(w.switch_seconds)
        and w.switch_seconds >= 0
        and _number(w.multiplier)
        and w.multiplier > 0
    ):
        raise ValueError("invalid window or cost")
    if w.current is not None and (not isinstance(w.current, str) or not w.current):
        raise ValueError("current topic must be a nonempty string or null")
    previous_end = w.end
    for start, end in w.later:
        if not (_number(start) and _number(end) and previous_end <= start < end):
            raise ValueError("supply ordered, nonoverlapping future windows")
        previous_end = end
    seen = set()
    for q in queue:
        if not isinstance(q, Request):
            raise TypeError("expected Request")
        if type(q.key) is not int or q.key in seen:
            raise ValueError("keys must be unique integers")
        seen.add(q.key)
        if not (
            _number(q.arrival)
            and q.arrival <= w.now
            and type(q.agents) is int
            and q.agents > 0
            and _number(q.estimate)
            and q.estimate > 0
            and isinstance(q.topic, str)
            and q.topic
        ):
            raise ValueError(
                "expected an arrived request with positive agents, estimate and a topic"
            )


def _load(ordered, window):
    """Estimate one day of pressure and the last FIFO prefix at risk.

    Keep a 240s reserve and allow 35% extra for switches and slowdowns.
    Forecast from currently known slots only, not from realised arrivals.
    The prefix is an alarm for the whole queue, not a promise of service.
    """
    now = window.now
    room = min(DAY, window.end - now)
    capacity = room + sum(max(0, min(now + DAY, b) - a) for a, b in window.later)
    total = sum(q.estimate for q in ordered)
    load = total / max(1, capacity)
    work = 0.0
    protected = 0
    for j, q in enumerate(ordered, 1):
        work += q.estimate * 1.35
        deadline = q.arrival + DAY
        available = max(0, min(window.end, deadline) - now)
        for a, b in window.later:
            if a >= deadline:
                break
            available += min(b, deadline) - a
        if work + 240 > available:
            protected = j
    return load, protected


def _rank(ordered, w, policy):
    """Internal path for an already validated queue sorted by arrival and key."""
    room = w.end - w.now
    fit = []
    for q in ordered:
        cost = q.estimate * w.multiplier
        if w.current is not None and q.topic != w.current:
            cost += w.switch_seconds
        if cost <= room:
            fit.append((q, cost))
    if not fit:
        return Decision(None, "empty" if not ordered else "no_fit")
    oldest = fit[0][0]
    load = None
    protected = 0

    def pick(pair, reason):
        return Decision(pair[0].key, reason, pair[1], len(fit), load, protected)

    if policy == "fifo":
        return pick(fit[0], "oldest")
    if policy in THRESHOLDS and w.now >= oldest.arrival + THRESHOLDS[policy]:
        return pick(fit[0], "age")
    if policy in THRESHOLDS or policy == "most_agents":
        return pick(max(fit, key=lambda p: p[0].agents), "agents")
    if policy == "efficient":
        return pick(max(fit, key=lambda p: p[0].agents / p[1]), "agents_per_second")
    if policy == "topic":
        match = next((p for p in fit if p[0].topic == w.current), None)
        return pick(match, "same_topic") if match else pick(fit[0], "oldest")
    if policy != "adaptive":
        raise ValueError("unknown policy")
    load, protected = _load(ordered, w)
    # When switching matters, continue a nearby topic after the first answer.
    same = w.switch_seconds > 0 and w.current is not None
    tight = protected or load >= 0.7
    if w.now - oldest.arrival >= 48 * HOUR:
        return pick(fit[0], "long_wait")
    if tight and not same:
        return pick(fit[0], "protect" if protected else "pressure")
    if tight:
        lag = 4 if load < 0.7 else 24
        block = [
            p
            for p in fit
            if p[0].topic == w.current and p[0].arrival <= oldest.arrival + lag * HOUR
        ]
        if not block:
            return pick(fit[0], "protect" if protected else "pressure")
        # Cases are scored within a limited look-back. Give extra
        # weight to long answers only while the person is in focus.
        q0 = block[0][0]

        def key(p):
            q = p[0]
            dt = (q.arrival - q0.arrival) / HOUR
            return (
                (6 if w.multiplier == 1 else 0) * math.log2(q.estimate / 90)
                + 2 * math.log2(q.agents)
                - dt
            )

        return pick(max(block, key=key), "oldest_topic")
    if same:
        block = [p for p in fit if p[0].topic == w.current]
    else:
        block = []

    def value(pair):
        q = pair[0]
        return (
            q.agents * (1 + 8 * (w.now - q.arrival) / DAY) * math.sqrt(q.estimate / 90)
        )

    return pick(max(block or fit, key=value), "impact_topic" if block else "impact")


def choose(queue, window, policy="adaptive"):
    """Return one recommendation, using visible information only. Times in seconds."""
    if not isinstance(window, Window):
        raise TypeError("expected Window")
    if policy not in POLICIES:
        raise ValueError("unknown policy")
    queue = tuple(queue)
    _validate(queue, window)
    return _rank(sorted(queue, key=lambda q: (q.arrival, q.key)), window, policy)


def main():
    try:
        obj = json.load(sys.stdin)
        if not isinstance(obj, dict) or set(obj) - {"queue", "window", "policy"}:
            raise ValueError("expected queue, window and optional policy")
        w = Window(**obj["window"])
        queue = [Request(**q) for q in obj["queue"]]
        print(
            json.dumps(
                asdict(choose(queue, w, obj.get("policy", "adaptive"))), allow_nan=False
            )
        )
    except (KeyError, TypeError, ValueError, OverflowError) as ex:
        sys.exit("Invalid snapshot: " + str(ex))


if __name__ == "__main__":
    main()
