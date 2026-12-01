"""A realistic open-plan office floor for the app: 48 x 24 m plate, central core, ring corridor, ceiling-void trays.

Illustrative DEMO data, not a real building. The layout follows a common speculative-office pattern: a central core
(riser cupboard, WCs, lifts, stairs) wrapped by a corridor, open-plan zones on the facades, meeting rooms, a tea point,
a comms room and a lab. Cable tray runs in the ceiling void along the corridor ring and out along two east-west
spines; each load is a sub-circuit taken from the nearest tray node (two choices for big spaces).

Loads use typical design densities (CIBSE Guide F / BCO 2023 order of magnitude, before diversity):
small power 25 W/m2, lighting 8 W/m2, lab 60 W/m2, comms room 1 kW/m2, tea point 12 kW fixed, lift 15 kW.
python -m benchmark_data.office_floor  -> benchmark_data/office_floor.json
"""
import json
from pathlib import Path

from bench.data import floor

EXTRA_CABLES = [{"size_mm2": 95, "r_ohm_km": 0.193, "amp_a": 232, "cost_usd_m": 48.0},
                {"size_mm2": 120, "r_ohm_km": 0.153, "amp_a": 269, "cost_usd_m": 60.0}]

TRAY_Y = (7.5, 16.2)                                      # south and north tray, in the corridor ceiling
TRAY_X = (3, 8, 12.5, 16.8, 20, 24, 28, 31.2, 36, 40.5, 45)
TRAY_USD_M = 40.0                                         # a new tray supplied and fixed, per metre: a DEMO figure
RISER = (19.5, 12.0)                                      # riser cupboard in the west of the core

# name, long name, x, y, w, d (m), loads: (suffix, kind, kW or W/m2 rule)
SPACES = [
    ("OP1", "Open plan south-west", 0, 0, 16, 6.6, "office"),
    ("MR1", "Meeting room 1", 16, 0, 4, 6.6, "meeting"),
    ("MR2", "Meeting room 2", 20, 0, 4, 6.6, "meeting"),
    ("TEA", "Tea point", 24, 0, 6, 6.6, "tea"),
    ("OP2", "Open plan south-east", 30, 0, 18, 6.6, "office"),
    ("OP3", "Open plan north-west", 0, 17.4, 18, 6.6, "office"),
    ("PRT", "Print and post", 18, 17.4, 3, 6.6, "print"),
    ("FOC", "Focus rooms", 21, 17.4, 3, 6.6, "meeting"),
    ("MR3", "Meeting room 3", 24, 17.4, 3, 6.6, "meeting"),
    ("MR4", "Meeting room 4", 27, 17.4, 3, 6.6, "meeting"),
    ("OP4", "Open plan north-east", 30, 17.4, 18, 6.6, "office"),
    ("COL", "Collaboration zone", 0, 6.6, 15.6, 10.8, "office"),
    ("COM", "Comms room", 32.4, 6.6, 5.6, 5.4, "comms"),
    ("STO", "Store", 32.4, 12, 5.6, 5.4, "store"),
    ("LAB", "Lab", 38, 6.6, 10, 10.8, "lab"),
    ("RSR", "Riser cupboard", 18, 9, 3, 6, None),
    ("WC1", "WCs", 21, 9, 4, 6, "wc"),
    ("LFT", "Lifts", 25, 9, 3, 6, "lift"),
    ("STR", "Stair", 28, 9, 2, 6, "wc"),
]
CORRIDORS = [("CS", "South corridor", 15.6, 6.6, 16.8, 2.4), ("CN", "North corridor", 15.6, 15, 16.8, 2.4),
             ("CW", "West corridor", 15.6, 9, 2.4, 6), ("CE", "East corridor", 30, 9, 2.4, 6)]


CORE = {"RSR", "WC1", "LFT", "STR"}
OPEN_PLAN = {"OP1", "OP2", "OP3", "OP4", "COL"}  # zones, no walls of their own
# room -> (wall side, position along that wall in plan metres, clear width); a lift lobby is an opening without a leaf
DOORS = {"MR1": ("N", 18, 0.9), "MR2": ("N", 22, 0.9), "TEA": ("N", 27, 1.2), "PRT": ("S", 19.5, 0.9),
         "FOC": ("S", 22.5, 0.9), "MR3": ("S", 25.5, 0.9), "MR4": ("S", 28.5, 0.9), "COM": ("W", 10.5, 0.9),
         "STO": ("W", 13.5, 0.9), "LAB": ("S", 40, 1.2), "RSR": ("W", 12, 0.9), "WC1": ("S", 23, 0.9),
         "LFT": ("N", 26.5, 2.0), "STR": ("E", 12, 0.9)}
GRID = {"x": [0, 8, 16, 24, 32, 40, 48], "y": [0, 8, 16, 24]}  # 8 m structural grid, columns at the crossings
# One colour per catalogue size, thin to thick: the plan, the 3D view and the IFC surface styles all read this.
CABLE_COLOURS = ["#6aa7f8", "#5596f6", "#4285f4", "#3275ee", "#2866e4", "#2158d6", "#1c4bc4", "#183fae", "#153494",
                 "#122a78", "#0e1f5a"]


def architecture(plate_w: float, plate_d: float) -> tuple[list[dict], list[dict]]:
    """Walls (door openings already cut out) and doors, from the enclosed rooms' rectangles.

    Shared edges are merged, edges on the facade are left to the facade wall, and a wall that touches the core is a
    core wall. Every wall is axis-aligned: {"x1","y1","x2","y2","t","kind"}."""
    lines: dict[tuple[str, float], list[tuple[float, float, bool]]] = {}
    for sid, _, x, y, w, d, _ in SPACES:
        if sid in OPEN_PLAN:
            continue
        for axis, c, a, b in (("h", y, x, x + w), ("h", y + d, x, x + w), ("v", x, y, y + d), ("v", x + w, y, y + d)):
            if c in (0, plate_d if axis == "h" else plate_w):
                continue
            lines.setdefault((axis, c), []).append((a, b, sid in CORE))
    doors, cuts = [], {}
    rect = {s[0]: s[2:6] for s in SPACES}
    for sid, (side, at, width) in DOORS.items():
        x, y, w, d = rect[sid]
        axis, c = ("h", y + d if side == "N" else y) if side in "NS" else ("v", x if side == "W" else x + w)
        cuts.setdefault((axis, c), []).append((at - width / 2, at + width / 2))
        doors.append({"room": sid, "axis": axis, "c": c, "at": at, "w": width,
                      "into": -1 if side in "NE" else 1,  # leaf swings into the room: towards -y/-x for N/E walls
                      "leaf": sid != "LFT"})
    walls = []
    for (axis, c), spans in sorted(lines.items()):
        marks = sorted({v for a, b, _ in spans for v in (a, b)} | {v for cut in cuts.get((axis, c), []) for v in cut})
        for a, b in zip(marks, marks[1:]):
            mid = (a + b) / 2
            covering = [core for lo, hi, core in spans if lo <= mid <= hi]
            if not covering or any(lo <= mid <= hi for lo, hi in cuts.get((axis, c), [])):
                continue
            wall = {"t": 0.2 if any(covering) else 0.1, "kind": "core" if any(covering) else "partition"}
            wall.update({"x1": a, "y1": c, "x2": b, "y2": c} if axis == "h" else {"x1": c, "y1": a, "x2": c, "y2": b})
            if walls and walls[-1]["kind"] == wall["kind"] and (walls[-1]["x2"], walls[-1]["y2"]) == (wall["x1"], wall["y1"]) \
                    and (walls[-1]["y1"] == wall["y2"] if axis == "h" else walls[-1]["x1"] == wall["x2"]):
                walls[-1].update(x2=wall["x2"], y2=wall["y2"])  # same line, same kind, touching: one wall
            else:
                walls.append(wall)
    t = 0.3
    walls += [{"x1": 0, "y1": 0, "x2": plate_w, "y2": 0, "t": t, "kind": "facade"},
              {"x1": 0, "y1": plate_d, "x2": plate_w, "y2": plate_d, "t": t, "kind": "facade"},
              {"x1": 0, "y1": 0, "x2": 0, "y2": plate_d, "t": t, "kind": "facade"},
              {"x1": plate_w, "y1": 0, "x2": plate_w, "y2": plate_d, "t": t, "kind": "facade"}]
    return walls, doors


def loads(kind: str, area: float) -> list[tuple[str, str, float, str]]:
    """(suffix, label, kW, category) per sub-circuit."""
    light = ("L", "lighting", round(8 * area / 1000, 2), "lighting")
    return {
        "office": [("P", "small power", round(25 * area / 1000, 1), "power"), light],
        "meeting": [("P", "small power + AV", round(30 * area / 1000 + 1.0, 1), "power"), light],
        "tea": [("P", "tea point (boiler, dishwasher)", 12.0, "power"), light],
        "print": [("P", "printers", 4.0, "power"), light],
        "comms": [("P", "comms racks + cooling", round(1000 * area / 1000, 1), "power"), light],
        "store": [light],
        "lab": [("P", "benches", round(60 * area / 1000, 1), "power"), light],
        "wc": [light],
        "lift": [("P", "lift motor room", 15.0, "power")],
    }[kind]


def nearest_tray(x: float, y: float) -> list[tuple[str, float]]:
    """Tray nodes a drop can reach: the closest one on each tray line, with the Manhattan drop length + 3 m vertical."""
    out = []
    for j, ty in enumerate(TRAY_Y):
        i, tx = min(enumerate(TRAY_X), key=lambda t: abs(t[1] - x))
        out.append((f"T{j}_{i}", round(abs(tx - x) + abs(ty - y) + 3.0, 1)))
    return sorted(out, key=lambda t: t[1])


def generate() -> dict:
    base = floor()
    nodes = {"R": {"x": RISER[0], "y": RISER[1], "kind": "riser"}}
    edges = []
    for j, ty in enumerate(TRAY_Y):
        for i, tx in enumerate(TRAY_X):
            nodes[f"T{j}_{i}"] = {"x": tx, "y": ty, "kind": "waypoint"}
            if i:
                edges.append([f"T{j}_{i-1}", f"T{j}_{i}", round(tx - TRAY_X[i - 1], 1)])
    for i in (0, 3, 7, 10):  # risers between the two trays: both facades and both sides of the core
        edges.append([f"T0_{i}", f"T1_{i}", round(TRAY_Y[1] - TRAY_Y[0], 1)])
    # Riser panel feeds out of the cupboard door onto the west corridor, then up or down to either tray.
    edges += [["R", "T0_3", round(abs(RISER[0] - 16.8) + abs(RISER[1] - 7.5) + 1, 1)],
              ["R", "T1_3", round(abs(RISER[0] - 16.8) + abs(RISER[1] - 16.2) + 1, 1)]]
    # Plan route of every edge, for drawing and for the IFC sweep. Tray runs are straight; the two feeders leave the
    # cupboard side by side; a drop leaves the tray square, then turns to its box (power and lighting 0.2 m apart).
    key = lambda a, b: "|".join(sorted((a, b)))
    routes = {key(a, b): [[nodes[a]["x"], nodes[a]["y"]], [nodes[b]["x"], nodes[b]["y"]]] for a, b, _ in edges[:-2]}
    for t, off in (("T0_3", -0.15), ("T1_3", 0.15)):
        routes[key("R", t)] = [[RISER[0], RISER[1] + off], [16.8 + off, RISER[1] + off], [16.8 + off, nodes[t]["y"]]]

    rooms, spaces = {}, []
    for sid, name, x, y, w, d, kind in SPACES:
        area = w * d
        space = {"id": sid, "name": name, "x": x, "y": y, "w": w, "d": d, "area_m2": round(area, 1), "loads": [],
                 "kind": "open" if sid in OPEN_PLAN else "core" if sid in CORE else "room"}
        for k, (suffix, label, kw, cat) in enumerate(loads(kind, area) if kind else []):
            n = f"{sid}-{suffix}"
            cx, cy = x + w * (0.35 if k == 0 else 0.65), y + d / 2  # power DB and lighting controller side by side
            nodes[n] = {"x": round(cx, 2), "y": round(cy, 2), "kind": "room"}
            rooms[n] = {"name": f"{name} {label}", "kw": kw, "category": cat, "space": sid}
            reach = nearest_tray(cx, cy)
            for t, L in reach[: 2 if area > 60 else 1]:
                edges.append([t, n, L])
                tx = nodes[t]["x"] + (-0.1 if cat == "power" else 0.1)
                routes[key(t, n)] = [[tx, nodes[t]["y"]], [tx, round(cy, 2)], [round(cx, 2), round(cy, 2)]]
            space["loads"].append(n)
        spaces.append(space)
    for cid, name, x, y, w, d in CORRIDORS:
        spaces.append({"id": cid, "name": name, "x": x, "y": y, "w": w, "d": d, "area_m2": round(w * d, 1),
                       "loads": [], "corridor": True, "kind": "corridor"})
    walls, doors = architecture(48, 24)
    cables = [{**c, "color": col} for c, col in zip(base["cables"] + EXTRA_CABLES, CABLE_COLOURS, strict=True)]
    trays = [routes[key(a, b)] for a, b, _ in edges if nodes[a]["kind"] != "room" and nodes[b]["kind"] != "room"]
    return {**{k: base[k] for k in ("voltage_v", "power_factor", "install_usd_m", "economics")},
            "id": "office_floor", "name": "Level 3, open-plan office (DEMO)", "riser": "R",
            "plate": {"w": 48, "d": 24}, "nodes": nodes, "edges": edges, "cables": cables,
            "rooms": rooms, "spaces": spaces, "walls": walls, "doors": doors, "grid": GRID, "routes": routes,
            "trays": trays, "tray_usd_m": TRAY_USD_M}


if __name__ == "__main__":
    f = generate()
    out = Path(__file__).parent / "office_floor.json"
    out.write_text(json.dumps(f, indent=1))
    print(out, len(f["rooms"]), "loads", len(f["edges"]), "edges", round(sum(r["kw"] for r in f["rooms"].values()), 1), "kW")
