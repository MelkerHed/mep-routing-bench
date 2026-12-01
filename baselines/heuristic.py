"""Fast heuristic for large floors: build a routing tree, then size the cables exactly on that tree.

Two trees are tried, and the cheaper feasible design wins:
- shortest paths: Dijkstra from the riser, each room by its shortest path. Short paths keep voltage drop low, but
  rooms do not share trunks, so the cable bill runs high.
- shared trunks: the shortest-path Steiner heuristic (Takahashi and Matsuyama 1980). Grow the tree from the riser,
  each time joining the room closest to the tree by its shortest path to any tree node. Rooms share trunks, so the
  tree is shorter, but paths get longer and voltage drop may force thicker cable, or fail.
Sizing: the exact MILP restricted to the tree's edges. On a tree the route is fixed, only the sizes are chosen, so
this solves in well under a second even at 200 rooms. The result is a feasible design and an upper bound on Z*;
paired with the solver's lower bound it gives a proven gap (paper chapter 3).
"""
import time

import networkx as nx

from baselines.exact_milp import solve
from bench.physics import current_a, loss_usd_per_w, loss_w


def arcs(p: dict) -> nx.DiGraph:
    banned = {frozenset(e) for e in p["banned_edges"]}
    g = nx.DiGraph()
    for a, b, L in p["edges"]:
        if frozenset((a, b)) in banned:
            continue
        for u, v in ((a, b), (b, a)):
            if v != p["riser"] and u not in p["rooms"]:
                g.add_edge(u, v, weight=L)
    for u, v, _ in p.get("pinned", ()):  # a pinned run is the only way into its far end
        g.remove_edges_from([e for e in list(g.in_edges(v)) if e[0] != u])
    return g


def shortest_path_tree(p: dict) -> set:
    _, paths = nx.single_source_dijkstra(arcs(p), p["riser"])
    return {frozenset(e) for r in p["rooms"] for e in zip(paths[r], paths[r][1:])}


def shared_trunk_tree(p: dict) -> set | None:
    """Grow from the riser; join the nearest room through any tree node whose path up to the riser still has room
    for that room's current in the largest cable, so no trunk is overloaded."""
    g, parent, load = arcs(p), {}, {}
    tree, left = {p["riser"]}, set(p["rooms"])
    cap = max(c["amp_a"] for c in p["cables"] if c["size_mm2"] >= p["min_size_mm2"])
    amps = {r: current_a(p["rooms"][r]["kw"], p["voltage_v"], p["power_factor"]) for r in p["rooms"]}

    def upstream(n):
        while n != p["riser"]:
            yield n
            n = parent[n]

    while left:
        best = None
        for d in {amps[r] for r in left}:  # one search per load size: only trunks with spare capacity may grow
            grow = {n for n in tree if n not in p["rooms"] and all(load[m] + d <= cap for m in upstream(n))}
            dist, paths = nx.multi_source_dijkstra(g.subgraph(set(g) - (tree - grow)), grow)
            for r in left:
                if amps[r] == d and r in dist and (best is None or dist[r] < best[0]):
                    best = (dist[r], r, paths[r])
        if best is None:
            return None  # boxed in by full trunks; run() falls back to the shortest-path tree
        _, room, path = best
        for a, b in zip(path, path[1:]):
            parent[b] = a
        for n in upstream(room):
            load[n] = load.get(n, 0.0) + amps[room]
        tree |= set(path)
        left.discard(room)
    return {frozenset((parent[n], n)) for n in parent}


def size_on(p: dict, used: set) -> dict:
    tree = [e for e in p["edges"] if frozenset(e[:2]) in used]
    keep = {n for e in tree for n in e[:2]}
    return solve({**p, "edges": tree, "nodes": {n: v for n, v in p["nodes"].items() if n in keep}})


def upsized(p: dict, r: dict) -> dict:
    """The design with each cable moved up to the size whose price plus the present value of its own losses is lowest.
    Thicker cable carries the same current with less drop, so a feasible design stays feasible. cost_usd becomes the
    lifetime cost."""
    arcs_, rooms, k = r["design"]["arcs"], p["rooms"], loss_usd_per_w(p["economics"])
    length = {frozenset(e[:2]): e[2] for e in p["edges"]}
    amps = {a["to"]: current_a(rooms[a["to"]]["kw"], p["voltage_v"], p["power_factor"]) if a["to"] in rooms else 0.0 for a in arcs_}
    parent = {a["to"]: a["from"] for a in arcs_}
    for room in [n for n in amps if n in rooms]:
        n = parent[room]
        while n in amps:
            amps[n] += amps[room]
            n = parent[n]
    out, lifetime = [], r["cost_usd"]
    for a in arcs_:
        L, now = length[frozenset((a["from"], a["to"]))], next(c for c in p["cables"] if c["size_mm2"] == a["size_mm2"])
        own = lambda c: L * c["cost_usd_m"] + k * loss_w(amps[a["to"]], c["r_ohm_km"], L)  # noqa: E731
        best = min((c for c in p["cables"] if c["size_mm2"] >= a["size_mm2"]), key=own)
        lifetime += own(best) - L * now["cost_usd_m"]
        out.append({**a, "size_mm2": best["size_mm2"]})
    return {**r, "design": {"arcs": out}, "cost_usd": lifetime}


def run(p: dict, objective: str = "build") -> dict:
    t0 = time.perf_counter()
    trees = [t for t in (shortest_path_tree(p), shared_trunk_tree(p)) if t]
    found = [r for r in (size_on(p, t) for t in trees) if r["design"]]
    if objective == "lifetime":
        found = [upsized(p, r) for r in found]
    best = min(found, key=lambda r: r["cost_usd"])
    return {**best, "solver_seconds": time.perf_counter() - t0}
