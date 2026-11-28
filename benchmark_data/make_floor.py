"""Writes floor_01.json and cases.json. Every number is illustrative DEMO data, not a real building."""
import json
from pathlib import Path

HERE = Path(__file__).parent
XS = [0, 10, 20, 30, 40, 50]

nodes = {"R": {"x": 0, "y": -4, "kind": "riser"}}
edges = [["R", "S1", 4]]
for i, x in enumerate(XS, 1):
    nodes[f"S{i}"] = {"x": x, "y": 0, "kind": "waypoint"}  # south corridor
    nodes[f"N{i}"] = {"x": x, "y": 18, "kind": "waypoint"}  # north corridor
    nodes[f"RS{i}"] = {"x": x, "y": -6, "kind": "room"}  # south rooms, fed from S only
    nodes[f"RM{i}"] = {"x": x, "y": 9, "kind": "room"}  # middle rooms, fed from S or N
    edges += [[f"S{i}", f"RS{i}", 6], [f"S{i}", f"RM{i}", 9], [f"N{i}", f"RM{i}", 9]]
    if i > 1:
        edges += [[f"S{i-1}", f"S{i}", 10], [f"N{i-1}", f"N{i}", 10]]
edges += [["S1", "N1", 18], ["S6", "N6", 18]]

ROOM_TYPES = [("Office", 3.0, "power"), ("Lab", 8.0, "power"), ("Lighting zone", 1.5, "lighting"), ("Server room", 12.0, "power")]
rooms = {}
for n, rid in enumerate(r for r in nodes if nodes[r]["kind"] == "room"):
    name, kw, cat = ROOM_TYPES[n % len(ROOM_TYPES)]
    rooms[rid] = {"name": name, "kw": kw, "category": cat}

# Cu, 3-phase. r: IEC 60228 class 2 max DC resistance at 20 C. amp: rough IEC 60364-5-52 method B values. cost: made up.
cables = [
    {"size_mm2": s, "r_ohm_km": r, "amp_a": a, "cost_usd_m": c}
    for s, r, a, c in [(2.5, 7.41, 24, 2.0), (4, 4.61, 32, 2.8), (6, 3.08, 41, 3.9), (10, 1.83, 57, 6.0),
                       (16, 1.15, 76, 9.0), (25, 0.727, 101, 13.5), (35, 0.524, 125, 18.5),
                       (50, 0.387, 151, 26.0), (70, 0.268, 192, 36.0)]
]

floor = {"id": "floor_01", "voltage_v": 400, "power_factor": 0.9, "riser": "R", "install_usd_m": 8.0,
         "nodes": nodes, "edges": edges, "cables": cables, "rooms": rooms,
         # Lifetime cost of losses (chapter 2). Illustrative: price, equivalent full-loss hours, discount rate, life.
         "economics": {"energy_usd_kwh": 0.12, "loss_hours_per_year": 3000, "discount_rate": 0.05, "years": 25}}

rds_text = "\n".join(f"Room {rid} ({r['name']}): {r['kw']} kW, {r['category']} circuit." for rid, r in rooms.items())
DEFAULT = {"banned_edges": [], "min_size_mm2": 0, "vdrop_pct": {"lighting": 3.0, "power": 5.0}}
cases = [
    {"id": "base", "playbook_text": "Follow IEC 60364-5-52: 3% voltage drop for lighting, 5% for other loads.", "truth": DEFAULT},
    {"id": "clash", "playbook_text": "Same limits as IEC 60364-5-52 (3% lighting, 5% other). Ductwork clash: no cable may run in the corridor segment between S3 and S4.",
     "truth": {**DEFAULT, "banned_edges": [["S3", "S4"]]}},
    {"id": "strict", "playbook_text": "Client standard: no cable smaller than 6 mm2 anywhere, and voltage drop must stay under 2% for every load.",
     "truth": {**DEFAULT, "min_size_mm2": 6, "vdrop_pct": {"lighting": 2.0, "power": 2.0}}},
]
for c in cases:
    c["rds_text"] = rds_text

(HERE / "floor_01.json").write_text(json.dumps(floor, indent=1))
(HERE / "cases.json").write_text(json.dumps(cases, indent=1))
