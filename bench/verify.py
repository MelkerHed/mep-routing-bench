"""Independent post-solve check. Shares only physics.py with the solver, so a solver bug shows up here."""
import networkx as nx

import math

from bench.physics import current_a, loss_usd_per_w, loss_w, vdrop_pct


def verify(p: dict, design: dict) -> dict:
    """design = {"arcs": [{"from", "to", "size_mm2"}]}. Returns errors, BOM cost and worst voltage drop."""
    errors: list[str] = []
    lengths = {frozenset(e[:2]): e[2] for e in p["edges"]}
    banned = {frozenset(e) for e in p["banned_edges"]}
    cables = {c["size_mm2"]: c for c in p["cables"]}
    rooms = p["rooms"]

    t = nx.DiGraph()
    cost = 0.0
    for a in design.get("arcs", []):
        u, v, s = a.get("from"), a.get("to"), a.get("size_mm2")
        key = frozenset((u, v))
        if key not in lengths:
            errors.append(f"{u}->{v}: no such corridor edge")
            continue
        if key in banned:
            errors.append(f"{u}->{v}: edge is banned by the playbook")
        if s not in cables:
            errors.append(f"{u}->{v}: cable size {s} not in catalogue")
            continue
        if s < p["min_size_mm2"]:
            errors.append(f"{u}->{v}: {s} mm2 below minimum {p['min_size_mm2']}")
        t.add_edge(u, v, length=lengths[key], cable=cables[s])
        cost += lengths[key] * (cables[s]["cost_usd_m"] + p["install_usd_m"])
        cost += p.get("extra_usd", {}).get("|".join(sorted((u, v))), 0.0)  # a tray built for this run

    n_rule_errors = len(errors)
    riser = p["riser"]
    if riser not in t:
        return {"errors": errors + ["riser not connected"], "cost_usd": cost, "max_vdrop_pct": None}
    if not nx.is_arborescence(t):
        errors.append("design is not a single radial tree from the riser")
    reach = nx.descendants(t, riser) | {riser}
    for r in rooms:
        if r not in reach:
            errors.append(f"{r}: not supplied")
    for r in rooms:
        if r in t and t.out_degree(r):
            errors.append(f"{r}: cable routed through an occupied room")
    stray = set(t) - reach
    if stray:
        errors.append(f"cable not connected to the riser at {sorted(stray)}")
    if len(errors) > n_rule_errors:  # currents are meaningless on a broken topology
        return {"errors": errors, "cost_usd": cost, "max_vdrop_pct": None}

    amps = {n: current_a(rooms[n]["kw"], p["voltage_v"], p["power_factor"]) if n in rooms else 0.0 for n in t}
    for n in reversed(list(nx.topological_sort(t))):
        for child in t.successors(n):
            amps[n] += amps[child]
    u0 = p["voltage_v"] / math.sqrt(3)
    drop = {riser: 0.0}
    worst = 0.0
    loss = 0.0
    for u, v in nx.bfs_edges(t, riser):
        e = t.edges[u, v]
        if amps[v] > e["cable"]["amp_a"]:
            errors.append(f"{u}->{v}: {amps[v]:.1f} A exceeds {e['cable']['amp_a']} A for {e['cable']['size_mm2']} mm2")
        loss += loss_w(amps[v], e["cable"]["r_ohm_km"], e["length"])
        drop[v] = drop[u] + vdrop_pct(amps[v], e["cable"]["r_ohm_km"], e["length"], p["power_factor"], u0)
        if v in rooms:
            pct = drop[v]
            worst = max(worst, pct)
            limit = p["vdrop_pct"][rooms[v]["category"]]
            if pct > limit + 1e-9:
                errors.append(f"{v}: voltage drop {pct:.2f}% exceeds {limit}%")
    out = {"errors": errors, "cost_usd": round(cost, 2), "max_vdrop_pct": round(worst, 3), "loss_w": round(loss, 1)}
    if "economics" in p:
        out["lifetime_usd"] = round(cost + loss_usd_per_w(p["economics"]) * loss, 2)
    return out
