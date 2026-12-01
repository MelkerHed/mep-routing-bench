"""Exact baseline: radial feeder routing + cable sizing as one MILP on HiGHS. Its optimum is Z*.

For every directed arc a=(i,j) and cable size s:
  y[a,s] binary   cable of size s laid on a
  f[a,s] >= 0     current (A) carried on a by size s,  f[a,s] <= amp_s * y[a,s]
  u[v]   >= 0     voltage drop (% of U0) from the riser to node v
Flow conservation: inflow - outflow = room current (0 at waypoints); riser supplies everything.
Radial: at most one incoming cable per node, none into the riser, none out of rooms.
Drop: u[j] >= u[i] + sum_s k[a,s] f[a,s] - M (1 - sum_s y[a,s]);  u[room] <= limit.
  k[a,s] = % drop per ampere on arc a with size s (IEC 60364-5-52 G.52, see bench/physics.vdrop_pct).
  M = the largest drop limit: an inactive arc has f = 0, and u[i] <= M, so the constraint cannot bind (tight big-M).
Splitting current by size keeps the drop linear in f, so there is no bilinear size*current term.
Objective: min sum L (cost_s + install) y[a,s].
Valid inequalities (paper/02-formulation.qmd, Propositions 3-5): f <= min(amp_s, total demand) y ("cap"),
exactly one cable into each room ("room"), and a cable leaves a waypoint only if one enters it ("chain").
They leave Z* unchanged and lift the LP bound from about 50 % below Z* to about 8 % below.
"mc" adds one flow per room (Magnanti & Wong 1984): g[r,a] <= d_r y_a. It halves the LP gap on floor_01
but makes the model |rooms| times larger, and loses on the generated floors (experiments/scaling.json).
"""
import math
import time

import highspy
import numpy as np

from bench.physics import current_a, loss_usd_per_w, loss_w, vdrop_pct


CUTS = frozenset({"cap", "room", "chain"})


TANGENTS = 32


def solve(p: dict, relax: bool = False, cuts: frozenset = CUTS, objective: str = "build",
          time_limit: float | None = None, start: dict | None = None, progress=None) -> dict:
    """relax=True solves the LP relaxation. cuts picks the valid inequalities of paper/02-formulation.qmd.
    objective="lifetime" adds the present value of Joule losses (eq. 2.10), with f^2 under-estimated by tangents.
    start = a known feasible design (e.g. baselines/heuristic.py); HiGHS completes the continuous values and
    uses it as its first incumbent, so a time-limited run always returns at least that design.
    progress(event) is called while the solver works: {"seconds", "cost_usd", "bound_usd"} about ten times a second,
    plus "design" whenever a cheaper design is found. Returning True from it stops the solve.
    p["pinned"] (optional) = [from, to, size or None] runs the design must lay, at that size when one is given.
    p["extra_usd"] (optional) = {"a|b": usd} a fixed cost paid once when a cable is laid on that run, e.g. a new tray."""
    banned = {frozenset(e) for e in p["banned_edges"]}
    rooms = p["rooms"]
    sizes = [c for c in p["cables"] if c["size_mm2"] >= p["min_size_mm2"]]
    arcs = [(u, v, L) for a, b, L in p["edges"] if frozenset((a, b)) not in banned for u, v in ((a, b), (b, a))
            if v != p["riser"] and u not in rooms]
    demand = {n: current_a(rooms[n]["kw"], p["voltage_v"], p["power_factor"]) if n in rooms else 0.0 for n in p["nodes"]}
    big_m = max(p["vdrop_pct"].values())
    total = sum(demand.values())
    u0 = p["voltage_v"] / math.sqrt(3)
    extra = p.get("extra_usd", {})

    h = highspy.Highs()
    h.setOptionValue("output_flag", False)
    h.setOptionValue("mip_rel_gap", 0.0)
    if time_limit:
        h.setOptionValue("time_limit", float(time_limit))  # "Optimal" must mean proven, not within HiGHS's default 0.01 %
    y, f = {}, {}
    for u, v, L in arcs:
        for c in sizes:
            k = (u, v, c["size_mm2"])
            cost = L * (c["cost_usd_m"] + p["install_usd_m"]) + extra.get("|".join(sorted((u, v))), 0.0)
            y[k] = h.addVariable(lb=0, ub=1, obj=cost) if relax else h.addBinary(obj=cost)
            cap = min(c["amp_a"], total) if "cap" in cuts else c["amp_a"]
            f[k] = h.addVariable(lb=0, ub=cap)
            h.addConstr(f[k] <= cap * y[k])
            if objective == "lifetime":  # q >= f^2 via tangents at t: q >= 2 t f - t^2
                q = h.addVariable(lb=0, obj=loss_usd_per_w(p["economics"]) * loss_w(1.0, c["r_ohm_km"], L))
                for i in range(1, TANGENTS + 1):
                    t = cap * i / TANGENTS
                    h.addConstr(q - 2 * t * f[k] >= -t * t)
    u_var = {n: h.addVariable(lb=0, ub=0 if n == p["riser"] else big_m) for n in p["nodes"]}

    for n in p["nodes"]:
        if n == p["riser"]:
            continue
        inflow = [k for k in f if k[1] == n]
        outflow = [k for k in f if k[0] == n]
        h.addConstr(sum(f[k] for k in inflow) - sum(f[k] for k in outflow) == demand[n])
        if inflow:
            y_in = sum(y[k] for k in inflow)
            h.addConstr(y_in == 1 if "room" in cuts and n in rooms else y_in <= 1)
            if "chain" in cuts:  # a cable may leave a waypoint only if one enters it
                for k in outflow:
                    h.addConstr(y[k] <= y_in)
        if n in rooms:
            h.addConstr(u_var[n] <= p["vdrop_pct"][rooms[n]["category"]])
    if "mc" in cuts:  # one flow per room (paper/03): g[r,a] <= d_r y_a, sum_r g[r,a] = sum_s f[a,s]
        arc_y = {(a, b): sum(y[(a, b, c["size_mm2"])] for c in sizes) for a, b, _ in arcs}
        g = {(r, a): h.addVariable(lb=0, ub=demand[r]) for r in rooms for a in arc_y}
        for r in rooms:
            for a in arc_y:
                h.addConstr(g[r, a] <= demand[r] * arc_y[a])
            for n in p["nodes"]:
                if n == p["riser"]:
                    continue
                net = sum(g[r, a] for a in arc_y if a[1] == n) - sum(g[r, a] for a in arc_y if a[0] == n)
                h.addConstr(net == (demand[r] if n == r else 0.0))
        for a in arc_y:
            h.addConstr(sum(g[r, a] for r in rooms) - sum(f[(*a, c["size_mm2"])] for c in sizes) == 0)
    cab = {c["size_mm2"]: c for c in sizes}
    for a, b, L in arcs:
        ks = [(a, b, c["size_mm2"]) for c in sizes]
        drop = sum(vdrop_pct(1.0, cab[k[2]]["r_ohm_km"], L, p["power_factor"], u0) * f[k] for k in ks)
        h.addConstr(u_var[b] - u_var[a] - drop + big_m * (1 - sum(y[k] for k in ks)) >= 0)

    for u, v, s in p.get("pinned", ()):
        ks = [k for k in y if k[:2] == (u, v) and s in (None, k[2])]
        if not ks:  # the run is excluded, enters the riser, leaves a load, or is thinner than the smallest size allowed
            return {"status": "Infeasible", "design": None, "cost_usd": None, "solver_seconds": 0.0}
        h.addConstr(sum(y[k] for k in ks) == 1)
    if start and not relax:
        on = {(a["from"], a["to"], a["size_mm2"]) for a in start["arcs"]}
        idx = [v.index for v in y.values()]
        h.setSolution(len(idx), np.array(idx, dtype=np.int32), np.array([float(k in on) for k in y], dtype=np.float64))
    t0 = time.perf_counter()
    if progress and not relax:
        last = [0.0]

        def report(e, design=None):
            d, t = e.data_out, time.perf_counter() - t0
            if design is None and (t - last[0] < 0.1 or not math.isfinite(d.mip_dual_bound)):
                return
            last[0] = t
            cost = d.objective_function_value if design else d.mip_primal_bound
            if progress({"seconds": round(t, 2), "cost_usd": round(cost, 2) if math.isfinite(cost) else None,
                         "bound_usd": round(d.mip_dual_bound, 2) if math.isfinite(d.mip_dual_bound) else None,
                         **({"design": design} if design else {})}):
                e.interrupt()

        def improved(e):  # the callback's solution is indexed by column, like the y variables
            x = e.data_out.mip_solution
            report(e, {"arcs": [{"from": k[0], "to": k[1], "size_mm2": k[2]} for k, v in y.items() if x[v.index] > 0.5]})

        h.cbMipImprovingSolution.subscribe(improved)
        h.cbMipInterrupt.subscribe(report)
    h.minimize()
    seconds = time.perf_counter() - t0
    status = h.modelStatusToString(h.getModelStatus())
    has_design = status == "Optimal" or (status == "Time limit reached" and h.getInfo().primal_solution_status == 2)
    if not has_design:
        return {"status": status, "design": None, "cost_usd": None, "solver_seconds": seconds}
    if relax:
        return {"status": status, "design": None, "cost_usd": round(h.getInfo().objective_function_value, 2),
                "solver_seconds": seconds}
    vals = {k: h.val(v) for k, v in y.items()}
    design = {"arcs": [{"from": k[0], "to": k[1], "size_mm2": k[2]} for k, v in vals.items() if v > 0.5]}
    info = h.getInfo()
    return {"status": status, "design": design, "cost_usd": round(info.objective_function_value, 2),
            "bound_usd": round(info.mip_dual_bound, 2),
            "solver_seconds": seconds}


if __name__ == "__main__":
    from bench.data import cases, params
    from bench.verify import verify

    for c in cases():
        p = params(c["truth"])
        r = solve(p)
        print(c["id"], r["status"], r["cost_usd"], f"{r['solver_seconds']:.2f}s", verify(p, r["design"]) if r["design"] else "")
