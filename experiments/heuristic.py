"""Heuristic + bound for paper chapter 3: how good is the fast design, and can the solver improve on it?

python -m experiments.heuristic [time_limit_s]  -> experiments/heuristic.json
Per generated floor: the heuristic design (baselines/heuristic.py), then the exact MILP warm-started from it with a
time limit. The MILP's dual bound is a proven floor under Z*, so (design - bound) / design is a proven gap.
"""
import json
import sys
import time
from pathlib import Path

from baselines import heuristic
from baselines.exact_milp import solve
from bench.verify import verify
from benchmark_data.scale import generate
from experiments.scaling import SIZES


def pct(cost, bound):
    return round(100 * (cost - bound) / cost, 2)


def run(time_limit: float) -> list[dict]:
    rows = []
    for spine, depth in SIZES:
        p = generate(spine, depth)
        h = heuristic.run(p)
        t = time.perf_counter()
        m = solve(p, time_limit=time_limit, start=h["design"])
        best = m["cost_usd"] if m["cost_usd"] is not None and m["cost_usd"] < h["cost_usd"] else h["cost_usd"]
        design = m["design"] if best == m["cost_usd"] else h["design"]
        rows.append({"floor": p["id"], "rooms": len(p["rooms"]),
                     "heuristic_usd": h["cost_usd"], "heuristic_seconds": round(h["solver_seconds"], 2),
                     "warm_status": m["status"], "warm_usd": m["cost_usd"], "bound_usd": m.get("bound_usd"),
                     "warm_seconds": round(time.perf_counter() - t, 1),
                     "heuristic_gap_pct": pct(h["cost_usd"], m["bound_usd"]) if m.get("bound_usd") else None,
                     "best_gap_pct": pct(best, m["bound_usd"]) if m.get("bound_usd") else None,
                     "verifier_errors": len(verify(p, design)["errors"])})
        print(rows[-1], flush=True)
    return rows


if __name__ == "__main__":
    out = run(float(sys.argv[1]) if len(sys.argv) > 1 else 600)
    Path(__file__).with_name("heuristic.json").write_text(json.dumps(out, indent=1))
