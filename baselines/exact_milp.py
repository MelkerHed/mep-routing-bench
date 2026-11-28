"""Exact baseline: radial feeder routing + cable sizing as one MILP on HiGHS. Its optimum is Z*.

For every directed arc a=(i,j) and cable size s:
  y[a,s] binary   cable of size s laid on a
  f[a,s] >= 0     current (A) carried on a by size s,  f[a,s] <= amp_s * y[a,s]
  u[v]   >= 0     voltage drop (V) from the riser to node v
Flow conservation: inflow - outflow = room current (0 at waypoints); riser supplies everything.
Radial: at most one incoming cable per node, none into the riser, none out of rooms.
Drop: u[j] >= u[i] + sum_s sqrt(3) r_s L f[a,s] / 1000 - M (1 - sum_s y[a,s]);  u[room] <= limit.
Splitting current by size keeps the drop linear in f, so there is no bilinear size*current term.
Objective: min sum L (cost_s + install) y[a,s].
"""
import math
import time

import highspy

from bench.physics import current_a


def solve(p: dict) -> dict:
    banned = {frozenset(e) for e in p["banned_edges"]}
    rooms = p["rooms"]
    sizes = [c for c in p["cables"] if c["size_mm2"] >= p["min_size_mm2"]]
    arcs = [(u, v, L) for a, b, L in p["edges"] if frozenset((a, b)) not in banned for u, v in ((a, b), (b, a))
            if v != p["riser"] and u not in rooms]
    demand = {n: current_a(rooms[n]["kw"], p["voltage_v"], p["power_factor"]) if n in rooms else 0.0 for n in p["nodes"]}
    big_m = p["voltage_v"]

    h = highspy.Highs()
    h.setOptionValue("output_flag", False)
    y, f = {}, {}
    for u, v, L in arcs:
        for c in sizes:
            k = (u, v, c["size_mm2"])
            y[k] = h.addBinary(obj=L * (c["cost_usd_m"] + p["install_usd_m"]))
            f[k] = h.addVariable(lb=0, ub=c["amp_a"])
            h.addConstr(f[k] <= c["amp_a"] * y[k])
    u_var = {n: h.addVariable(lb=0, ub=0 if n == p["riser"] else big_m) for n in p["nodes"]}

    for n in p["nodes"]:
        if n == p["riser"]:
            continue
        inflow = [k for k in f if k[1] == n]
        outflow = [k for k in f if k[0] == n]
        h.addConstr(sum(f[k] for k in inflow) - sum(f[k] for k in outflow) == demand[n])
        if inflow:
            h.addConstr(sum(y[k] for k in inflow) <= 1)
        if n in rooms:
            h.addConstr(u_var[n] <= p["vdrop_pct"][rooms[n]["category"]] / 100 * p["voltage_v"])
    cab = {c["size_mm2"]: c for c in sizes}
    for a, b, L in arcs:
        ks = [(a, b, c["size_mm2"]) for c in sizes]
        drop = sum(math.sqrt(3) * cab[k[2]]["r_ohm_km"] * L / 1000 * f[k] for k in ks)
        h.addConstr(u_var[b] - u_var[a] - drop + big_m * (1 - sum(y[k] for k in ks)) >= 0)

    t0 = time.perf_counter()
    h.minimize()
    seconds = time.perf_counter() - t0
    status = h.modelStatusToString(h.getModelStatus())
    if status != "Optimal":
        return {"status": status, "design": None, "cost_usd": None, "solver_seconds": seconds}
    vals = {k: h.val(v) for k, v in y.items()}
    design = {"arcs": [{"from": k[0], "to": k[1], "size_mm2": k[2]} for k, v in vals.items() if v > 0.5]}
    return {"status": status, "design": design, "cost_usd": round(h.getInfo().objective_function_value, 2),
            "solver_seconds": seconds}


if __name__ == "__main__":
    from bench.data import cases, params
    from bench.verify import verify

    for c in cases():
        p = params(c["truth"])
        r = solve(p)
        print(c["id"], r["status"], r["cost_usd"], f"{r['solver_seconds']:.2f}s", verify(p, r["design"]) if r["design"] else "")
