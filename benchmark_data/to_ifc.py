"""Write the test floor and one solved design as an IFC4 model (opens in FreeCAD, BlenderBIM/Bonsai, Revit, any IFC viewer).

python -m benchmark_data.to_ifc base build   -> benchmark_data/ifc/floor_01_base_build.ifc

Rooms and corridors are IfcSpace, the riser is an IfcElectricDistributionBoard, every cable run is an IfcCableSegment
swept along its route at ceiling height, with its size, current and voltage drop in a property set.
Segments and the board carry ports connected source to sink, and all belong to one electrical IfcDistributionSystem,
so an IFC tool can trace each room back to the panel. Custom property sets use the MEPBench_ prefix, because the
Pset_ prefix is reserved for buildingSMART standard sets.
The S1-N1 and S6-N6 links cross the middle rooms in the ceiling void. Illustrative DEMO data.
"""
import math
import sys
from pathlib import Path

import ifcopenshell
import ifcopenshell.api.aggregate
import ifcopenshell.api.context
import ifcopenshell.api.geometry
import ifcopenshell.api.project
import ifcopenshell.api.pset
import ifcopenshell.api.root
import ifcopenshell.api.spatial
import ifcopenshell.api.system
import ifcopenshell.api.unit
from ifcopenshell.util.shape_builder import ShapeBuilder

from baselines.exact_milp import solve
from bench.data import cases, params
from bench.physics import current_a, loss_w, vdrop_pct

CEILING = 2.7
RISER_XY = (-4.0, 0.0)  # end of the south corridor, 4 m from S1 as in the data
ROOM_BOX = {"RS": (9.6, 9.0), "RM": (9.6, 15.0)}  # width x depth, m


def xy(p, n):
    return RISER_XY if n == p["riser"] else (p["nodes"][n]["x"], p["nodes"][n]["y"])


def design_rows(p, design):
    """Per arc: size, downstream current, drop on the arc and from the riser (same physics as the verifier)."""
    kids, amps = {}, {}
    for a in design["arcs"]:
        kids.setdefault(a["from"], []).append(a)

    def load(n):
        amps[n] = (current_a(p["rooms"][n]["kw"], p["voltage_v"], p["power_factor"]) if n in p["rooms"] else 0.0) + \
            sum(load(a["to"]) for a in kids.get(n, []))
        return amps[n]

    load(p["riser"])
    lengths = {frozenset(e[:2]): e[2] for e in p["edges"]}
    cab = {c["size_mm2"]: c for c in p["cables"]}
    u0, rows, stack = p["voltage_v"] / math.sqrt(3), [], [(p["riser"], 0.0)]
    while stack:
        n, d = stack.pop()
        for a in kids.get(n, []):
            c, L = cab[a["size_mm2"]], lengths[frozenset((a["from"], a["to"]))]
            dd = vdrop_pct(amps[a["to"]], c["r_ohm_km"], L, p["power_factor"], u0)
            rows.append({**a, "length_m": L, "current_a": amps[a["to"]], "rating_a": c["amp_a"], "drop_pct": dd,
                         "drop_from_riser_pct": d + dd, "loss_w": loss_w(amps[a["to"]], c["r_ohm_km"], L)})
            stack.append((a["to"], d + dd))
    return rows


def build(case_id: str, objective: str) -> Path:
    case = {c["id"]: c for c in cases()}[case_id]
    p = params(case["truth"])
    spaces = [{"name": rid, "long_name": room["name"], "rect": (x - w / 2, y - d / 2, w, d),
               "props": {"Load_kW": room["kw"], "LoadCategory": room["category"],
                         "VoltageDropLimit_pct": p["vdrop_pct"][room["category"]]}}
              for rid, room in p["rooms"].items() for (w, d), (x, y) in [(ROOM_BOX[rid[:2]], xy(p, rid))]]
    spaces += [{"name": name, "rect": (-6.0, y - 1.5, 61.0, 3.0), "inset": 0.0} for name, y in (("South corridor", 0.0), ("North corridor", 18.0))]
    m = model(p, solve(p, objective=objective)["design"], spaces, "Level 1", riser_xy=RISER_XY)
    out = Path(__file__).parent / "ifc" / f"floor_01_{case_id}_{objective}.ifc"
    out.parent.mkdir(exist_ok=True)
    m.header.file_name.name = out.name
    m.write(str(out))
    return out


def model(p: dict, design: dict, spaces: list[dict], storey_name: str, riser_xy=None) -> ifcopenshell.file:
    """spaces: [{"name", "long_name"?, "rect": (x, y, w, d), "props"?, "inset"?}]. Returns the IFC4 file in memory."""
    rows = design_rows(p, design)
    pos = (lambda n: riser_xy if n == p["riser"] else (p["nodes"][n]["x"], p["nodes"][n]["y"])) if riser_xy else \
        (lambda n: (p["nodes"][n]["x"], p["nodes"][n]["y"]))

    m = ifcopenshell.api.project.create_file(version="IFC4")
    m.header.file_name.author = ("Melker Hedlund",)
    m.header.file_name.organization = ("mep-routing-bench",)
    project = ifcopenshell.api.root.create_entity(m, ifc_class="IfcProject", name="MEP routing bench")
    ifcopenshell.api.unit.assign_unit(m, units=[ifcopenshell.api.unit.add_si_unit(m, unit_type=t)
                                                for t in ("LENGTHUNIT", "AREAUNIT", "VOLUMEUNIT")])  # metres, like the data
    model_ctx = ifcopenshell.api.context.add_context(m, context_type="Model")
    body = ifcopenshell.api.context.add_context(m, context_type="Model", context_identifier="Body",
                                                target_view="MODEL_VIEW", parent=model_ctx)
    site = ifcopenshell.api.root.create_entity(m, ifc_class="IfcSite", name="Demo site")
    bldg = ifcopenshell.api.root.create_entity(m, ifc_class="IfcBuilding", name="Demo building")
    storey = ifcopenshell.api.root.create_entity(m, ifc_class="IfcBuildingStorey", name=storey_name)
    ifcopenshell.api.aggregate.assign_object(m, relating_object=project, products=[site])
    ifcopenshell.api.aggregate.assign_object(m, relating_object=site, products=[bldg])
    ifcopenshell.api.aggregate.assign_object(m, relating_object=bldg, products=[storey])
    sb = ShapeBuilder(m)

    def place(product, items, props=None, pset="MEPBench_Design"):
        ifcopenshell.api.geometry.assign_representation(m, product=product,
                                                        representation=sb.get_representation(body, items))
        ifcopenshell.api.geometry.edit_object_placement(m, product=product)
        if props:
            ps = ifcopenshell.api.pset.add_pset(m, product=product, name=pset)
            ifcopenshell.api.pset.edit_pset(m, pset=ps, properties=props)
        return product

    elements = []
    for sp in spaces:
        x, y, w, d = sp["rect"]
        s = ifcopenshell.api.root.create_entity(m, ifc_class="IfcSpace", name=sp["name"])
        if sp.get("long_name"):
            s.LongName = sp["long_name"]
        g = sp.get("inset", 0.1)  # rooms sit 0.1 m inside their walls; corridors fill their strip
        place(s, sb.extrude(sb.rectangle(size=(w - 2 * g, d - 2 * g), position=(x + g, y + g)), 3.0), sp.get("props"))
        elements.append(s)

    board = ifcopenshell.api.root.create_entity(m, ifc_class="IfcElectricDistributionBoard", name="Riser panel",
                                                predefined_type="DISTRIBUTIONBOARD")
    rx, ry = pos(p["riser"])
    place(board, sb.block(position=(rx - 0.4, ry - 1.4, 0.0), x_length=0.8, y_length=0.3, z_length=2.0),
          {"Voltage_V": p["voltage_v"], "PowerFactor": p["power_factor"]})
    elements.append(board)

    seg_of = {}
    for r in rows:
        (x1, y1), (x2, y2) = pos(r["from"]), pos(r["to"])
        path = sb.polyline([(x1, y1, CEILING), (x2, y2, CEILING)])
        seg = ifcopenshell.api.root.create_entity(m, ifc_class="IfcCableSegment", name=f"{r['from']}-{r['to']}",
                                                  predefined_type="CABLESEGMENT")
        seg_of[r["to"]] = seg
        place(seg, sb.create_swept_disk_solid(path, 0.06 + 0.015 * math.sqrt(r["size_mm2"])),
              {"Size_mm2": r["size_mm2"], "Length_m": r["length_m"], "Current_A": round(r["current_a"], 2),
               "Rating_A": r["rating_a"], "VoltageDrop_pct": round(r["drop_pct"], 3),
               "VoltageDropFromRiser_pct": round(r["drop_from_riser_pct"], 3), "Loss_W": round(r["loss_w"], 1)})
        elements.append(seg)
    # Connectivity: board -> first segment, then each segment's sink port to the next segment's source port.
    def port(element, flow):
        pt = ifcopenshell.api.system.add_port(m, element=element)
        pt.FlowDirection, pt.PredefinedType, pt.SystemType = flow, "CABLE", "ELECTRICAL"
        return pt
    for r in rows:  # one source port per outgoing cable: an IFC port connects to exactly one other port
        up = port(board if r["from"] == p["riser"] else seg_of[r["from"]], "SOURCE")
        ifcopenshell.api.system.connect_port(m, port1=up, port2=port(seg_of[r["to"]], "SINK"), direction="SOURCE")
    system = ifcopenshell.api.system.add_system(m, ifc_class="IfcDistributionSystem")
    system.Name, system.PredefinedType = f"{storey_name} power", "ELECTRICAL"
    ifcopenshell.api.system.assign_system(m, products=[board, *seg_of.values()], system=system)

    sps = [e for e in elements if e.is_a("IfcSpace")]  # spaces are spatial, so they aggregate; elements are contained
    ifcopenshell.api.aggregate.assign_object(m, relating_object=storey, products=sps)
    ifcopenshell.api.spatial.assign_container(m, relating_structure=storey,
                                              products=[e for e in elements if not e.is_a("IfcSpace")])
    return m


if __name__ == "__main__":
    print(build(*(sys.argv[1:3] if len(sys.argv) > 2 else ("base", "build"))))
