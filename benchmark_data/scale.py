"""Generated floors for the scaling experiment (paper chapter 3). Illustrative DEMO data, like floor_01.

A spine corridor runs east from the panel. From every spine node a branch corridor runs north and one runs south;
neighbouring branches are linked at every depth, so routes can cross over. Each branch node has a room on each side.
The panel has a separate feeder edge to every spine node (home runs in the same tray), so total load can exceed one
cable's rating. Rooms = 4 * spine * depth.
"""
from bench.data import floor

EXTRA_CABLES = [{"size_mm2": 95, "r_ohm_km": 0.193, "amp_a": 232, "cost_usd_m": 48.0},
                {"size_mm2": 120, "r_ohm_km": 0.153, "amp_a": 269, "cost_usd_m": 60.0}]


def generate(spine: int, depth: int) -> dict:
    base = floor()
    nodes = {"R": {"x": -4, "y": 0, "kind": "riser"}}
    edges, rooms = [], {}
    for i in range(spine):
        x = 10 * i
        nodes[f"P{i}"] = {"x": x, "y": 0, "kind": "waypoint"}
        edges.append(["R", f"P{i}", 4 + x])
        if i:
            edges.append([f"P{i-1}", f"P{i}", 10])
        for side, sign in (("N", 1), ("S", -1)):
            prev = f"P{i}"
            for d in range(1, depth + 1):
                n = f"{side}{i}_{d}"
                nodes[n] = {"x": x, "y": sign * 10 * d, "kind": "waypoint"}
                edges.append([prev, n, 10])
                if i:
                    edges.append([f"{side}{i-1}_{d}", n, 10])
                for k, dx in (("a", -3), ("b", 3)):
                    r = f"R{n}{k}"
                    nodes[r] = {"x": x + dx, "y": sign * 10 * d, "kind": "room"}
                    edges.append([n, r, 6])
                prev = n
    types = [("Office", 3.0, "power"), ("Lab", 8.0, "power"), ("Lighting zone", 1.5, "lighting"), ("Server room", 12.0, "power")]
    for j, r in enumerate(n for n in nodes if nodes[n]["kind"] == "room"):
        name, kw, cat = types[j % len(types)]
        rooms[r] = {"name": name, "kw": kw, "category": cat}
    return {**base, "id": f"gen_{spine}x{depth}", "nodes": nodes, "edges": edges, "rooms": rooms,
            "cables": base["cables"] + EXTRA_CABLES,
            "banned_edges": [], "min_size_mm2": 0, "vdrop_pct": {"lighting": 3.0, "power": 5.0}}


if __name__ == "__main__":
    for s, d in [(3, 1), (4, 3), (10, 5)]:
        p = generate(s, d)
        print(p["id"], len(p["rooms"]), "rooms", len(p["edges"]), "edges")
