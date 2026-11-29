"""Scaling experiment for paper chapter 3: solve time and proven gap as the floor grows.

python -m experiments.scaling [time_limit_s] [formulation ...]  -> experiments/scaling.json (read by the paper)
Rows for the named formulations are replaced; rows for the others are kept, so one formulation can be rerun alone.
"""
import json
import sys
import time
from pathlib import Path

from baselines.exact_milp import CUTS, solve
from bench.verify import verify
from benchmark_data.scale import generate

SIZES = [(3, 1), (3, 2), (4, 3), (5, 5), (10, 5)]  # 12, 24, 48, 100, 200 rooms


FORMULATIONS = {"all three": CUTS, "no cuts": frozenset(), "one flow per room": CUTS | {"mc"}}


def run(time_limit: float, names=tuple(FORMULATIONS)) -> list[dict]:
    rows = []
    for spine, depth in SIZES:
        p = generate(spine, depth)
        for name in names:
            cuts = FORMULATIONS[name]
            if name == "no cuts" and len(p["rooms"]) > 24:
                continue  # the weak formulation already loses at 24 rooms; spend the time on bigger floors
            t = time.perf_counter()
            r = solve(p, cuts=cuts, time_limit=time_limit)
            v = verify(p, r["design"]) if r["design"] else {"errors": ["no design"]}
            gap = None if r["cost_usd"] is None else 100 * (r["cost_usd"] - r["bound_usd"]) / r["cost_usd"]
            rows.append({"floor": p["id"], "rooms": len(p["rooms"]), "cuts": name,
                         "status": r["status"], "cost_usd": r["cost_usd"], "bound_usd": r.get("bound_usd"),
                         "gap_pct": None if gap is None else round(gap, 2), "seconds": round(time.perf_counter() - t, 1),
                         "verifier_errors": len(v["errors"])})
            print(rows[-1], flush=True)
    return rows


if __name__ == "__main__":
    names = tuple(sys.argv[2:]) or tuple(FORMULATIONS)
    out = Path(__file__).with_name("scaling.json")
    kept = [r for r in json.loads(out.read_text()) if r["cuts"] not in names] if out.exists() else []
    out.write_text(json.dumps(kept + run(float(sys.argv[1]) if len(sys.argv) > 1 else 600, names), indent=1))
