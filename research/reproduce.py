"""Rebuild the simulation and compare the public summary with local results."""

import argparse
import filecmp
import hashlib
import os
import shutil
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def reproduce(a):
    ref = ROOT / "summary.json"
    dst = a.out.resolve()
    if not __debug__ or os.environ.get("PYTHONOPTIMIZE"):
        raise SystemExit("Run without optimization to retain data checks.")
    os.umask(0o077)
    dst.mkdir(exist_ok=False, mode=0o700)

    def node(script, name, *args):
        with (dst / name).open("xb") as f:
            subprocess.run(
                ["node", script + ".mjs", *args],
                cwd=ROOT,
                stdout=f,
                check=True,
            )

    def py(script, *args):
        subprocess.run(
            [sys.executable, "-B", script + ".py", *args], cwd=ROOT, check=True
        )

    def first():
        node("study", "full.jsonl", "slots", "streams", "calibration")
        py("study", dst / "full.jsonl", dst / "analysis")
        py("oracle", dst / "full.jsonl", dst / "oracle.csv")

    def second():
        node("holdout", "holdout.jsonl")
        py("holdout", dst / "holdout.jsonl", dst / "validation.json")

    def refine():
        node("refine", "refine.jsonl")
        py("refine", dst / "refine.jsonl", dst / "frontier.json")

    def debit(n):
        node("balance", f"balance-{n}.tmp", str(n))
        node("balance", f"reserve-{n}.tmp", str(n), "--reserve")

    rates = [20, 32, 36, 48]
    with ThreadPoolExecutor(max_workers=a.workers) as ex:
        jobs = [ex.submit(debit, r) for r in reversed(rates)]
        jobs.extend(
            [
                ex.submit(first),
                ex.submit(second),
                ex.submit(refine),
                ex.submit(node, "gaps", "deadlines.jsonl"),
            ]
        )
        for job in jobs:
            job.result()
    for kind, out, flags in [
        ("balance", "budget.json", []),
        ("reserve", "reserve.json", ["--reserve"]),
    ]:
        path = dst / (kind + ".jsonl")
        with path.open("xb") as stream:
            for rate in rates:
                part = dst / f"{kind}-{rate}.tmp"
                with part.open("rb") as f:
                    shutil.copyfileobj(f, stream)
                part.unlink()
        py("balance", path, dst / out, *flags)
    py("report", dst, dst / "facts.json")
    names = sorted(p.relative_to(dst) for p in dst.rglob("*") if p.is_file())
    if a.verify and not filecmp.cmp(ref, dst / "facts.json", shallow=False):
        raise SystemExit("Results differ from research/summary.json")
    with (dst / "SHA256SUMS").open("x") as f:
        for path in names:
            f.write(
                hashlib.sha256((dst / path).read_bytes()).hexdigest()
                + "  "
                + path.as_posix()
                + "\n"
            )
    print("Checked" if a.verify else "Built", len(names), "files in", dst)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("out", type=Path)
    p.add_argument("--verify", action="store_true")
    p.add_argument("--workers", type=int, choices=range(1, 9), default=4)
    reproduce(p.parse_args())
