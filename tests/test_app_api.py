"""API tests: the app must return the solver's own numbers, reject bad input, and export a valid, traceable IFC."""
import json

import ifcopenshell
import ifcopenshell.util.system
import ifcopenshell.validate
import pytest
from fastapi.testclient import TestClient

from app.api.main import app

c = TestClient(app)


@pytest.fixture(scope="module")
def base():
    r = c.post("/api/solve", json={})
    assert r.status_code == 200
    return r.json()


def test_floor_lists_spaces_and_loads():
    f = c.get("/api/floors/office_floor").json()
    assert len(f["rooms"]) == 32 and any(s["id"] == "COM" for s in f["spaces"])
    assert c.get("/api/floors/nope").status_code == 404


def test_base_design_is_proven_optimal_and_verifier_clean(base):
    assert base["status"] == "Optimal" and base["gap_pct"] == 0
    assert base["verify"]["errors"] == []
    assert abs(base["verify"]["cost_usd"] - base["cost_usd"]) < 0.01
    assert all(l["drop_pct"] <= l["limit_pct"] + 1e-6 for l in base["loads"])
    bom_total = sum(b["cable_usd"] + b["install_usd"] for b in base["bom"])
    assert abs(bom_total - base["cost_usd"]) < 0.5  # the bill of materials adds up to the objective
    assert len({r["ref"] for r in base["rows"]}) == len(base["rows"])


def test_banning_a_used_corridor_reroutes_and_never_costs_less(base):
    used = next(r for r in base["rows"] if r["from"].startswith("T") and r["to"].startswith("T"))
    r = c.post("/api/solve", json={"rules": {"banned_edges": [[used["from"], used["to"]]]}}).json()
    assert r["status"] == "Optimal" and r["verify"]["errors"] == []
    assert {frozenset((x["from"], x["to"])) for x in r["rows"]}.isdisjoint({frozenset((used["from"], used["to"]))})
    assert r["cost_usd"] >= base["cost_usd"] - 0.01


def test_bad_input_is_rejected_not_solved():
    assert c.post("/api/solve", json={"rules": {"banned_edges": [["R", "XYZ"]]}}).status_code == 422
    assert c.post("/api/solve", json={"rules": {"vdrop_pct": {"lighting": 0}}}).status_code == 422
    assert c.post("/api/solve", json={"time_limit": 999}).status_code == 422


def test_impossible_rules_say_so_instead_of_returning_a_design():
    r = c.post("/api/solve", json={"rules": {"banned_edges": [["R", "T0_3"], ["R", "T1_3"]]}}).json()  # riser cut off
    assert r["design"] is None and "Relax" in r["message"]


def test_ifc_download_is_schema_valid_and_every_load_traces_to_the_panel(tmp_path):
    r = c.post("/api/ifc", json={})
    assert r.status_code == 200 and r.headers["content-disposition"].endswith('.ifc"')
    path = tmp_path / "m.ifc"
    path.write_bytes(r.content)
    m = ifcopenshell.open(str(path))
    log = ifcopenshell.validate.json_logger()
    ifcopenshell.validate.validate(m, log, express_rules=True)
    assert log.statements == []
    segs = m.by_type("IfcCableSegment")
    assert len(segs) >= 32  # one segment per load plus shared trunks
    board = next(b for b in m.by_type("IfcElectricDistributionBoard") if b.Name == "Riser panel")
    terminals = [b for b in m.by_type("IfcElectricDistributionBoard") if b != board] + list(m.by_type("IfcJunctionBox"))
    assert len(terminals) == 32 and len(m.by_type("IfcWall")) > 30 and m.by_type("IfcCableCarrierSegment")
    assert m.by_type("IfcSurfaceStyleShading")  # cables carry their size colour in the file itself
    for s in list(segs) + terminals:
        e, hops = s, 0
        while e != board:
            up = ifcopenshell.util.system.get_connected_from(e, flow_direction="SINK")
            assert len(up) == 1
            e, hops = up[0], hops + 1
            assert hops < 50


def test_quick_mode_returns_a_verified_heuristic_design_fast():
    import time
    t0 = time.perf_counter()
    r = c.post("/api/solve", json={"proof": False, "rules": {"min_size_mm2": 4}}).json()
    assert time.perf_counter() - t0 < 3
    assert r["status"] == "Heuristic" and r["gap_pct"] is None and r["verify"]["errors"] == []


def test_under_lifetime_cost_the_quick_design_is_sized_for_losses_and_stays_within_the_rules():
    build = c.post("/api/solve", json={"proof": False}).json()
    life = c.post("/api/solve", json={"proof": False, "objective": "lifetime"}).json()
    assert life["status"] == "Heuristic" and life["verify"]["errors"] == []
    assert life["verify"]["lifetime_usd"] < 0.75 * build["verify"]["lifetime_usd"]  # thicker cable pays for itself in losses
    assert life["cost_usd"] == pytest.approx(life["verify"]["lifetime_usd"], abs=0.01)  # its own figure is the checker's


def test_an_infeasible_floor_still_exports_the_building_without_cables(tmp_path):
    cut = {"rules": {"banned_edges": [["R", "T0_3"], ["R", "T1_3"]]}}
    assert c.post("/api/solve", json=cut).json()["design"] is None
    r = c.post("/api/ifc", json=cut)
    assert r.status_code == 200
    path = tmp_path / "bare.ifc"
    path.write_bytes(r.content)
    m = ifcopenshell.open(str(path))
    assert m.by_type("IfcWall") and not m.by_type("IfcCableSegment")


ANSWER = {"name": "South feeder only", "summary": "Excluded one tray run.", "unsupported": "", "objective": "lifetime",
          "lighting_drop_pct": 2, "power_drop_pct": 5, "min_size_mm2": 4, "banned_runs": ["R|T1_3", "R|T1_3"]}


@pytest.fixture
def assistant(monkeypatch):
    """The model is replaced by a canned answer; what is under test is everything the app does around it."""
    from bench import llm
    said = dict(ANSWER)
    seen = {}
    monkeypatch.setattr(llm, "API_KEY", "test")
    monkeypatch.setattr(llm, "call", lambda name, system, prompt, schema, effort: (seen.update(prompt=prompt, schema=schema), (said, 0.02))[1])
    return said, seen


def test_assist_turns_the_answer_into_rules_the_solver_accepts(assistant):
    _, seen = assistant
    r = c.post("/api/assist", json={"instruction": "south feeder only, lighting under 2 %"})
    assert r.status_code == 200
    out = r.json()
    assert out["rules"] == {"banned_edges": [["R", "T1_3"]], "min_size_mm2": 4, "vdrop_pct": {"lighting": 2, "power": 5}, "pinned": [], "new_trays": []}
    assert out["objective"] == "lifetime" and out["name"] == "South feeder only" and out["cost_usd"] == 0.02
    assert c.post("/api/solve", json={"rules": out["rules"], "proof": False}).json()["verify"]["errors"] == []
    # The model may only name tray runs that exist, and it is shown the instruction and the current rules.
    assert "R|T1_3" in seen["schema"]["properties"]["banned_runs"]["items"]["enum"]
    assert "south feeder only" in seen["prompt"]


def test_assist_refuses_an_answer_outside_the_solver_limits(assistant):
    said, _ = assistant
    said["lighting_drop_pct"] = 40
    assert c.post("/api/assist", json={"instruction": "no limit on lighting"}).status_code == 422


def test_assist_needs_a_key_and_a_real_instruction(monkeypatch):
    from bench import llm
    assert c.post("/api/assist", json={"instruction": "x"}).status_code == 422
    monkeypatch.setattr(llm, "API_KEY", None)
    assert c.post("/api/assist", json={"instruction": "south feeder only"}).status_code == 503


def test_stream_tells_the_solve_as_it_happens_and_ends_on_the_same_answer():
    body = {"rules": {"banned_edges": [["R", "T1_3"]], "vdrop_pct": {"lighting": 2, "power": 5}}}
    events = [json.loads(line) for line in c.post("/api/solve/stream", json=body).text.splitlines()]
    assert events[0]["type"] == "design" and events[0]["solution"]["status"] == "Heuristic"
    assert events[-1]["type"] == "done"
    designs = [e["solution"] for e in events if e["type"] == "design"]
    costs = [d["cost_usd"] for d in designs]
    assert costs == sorted(set(costs), reverse=True) and len(costs) > 1  # each one cheaper: the solver beat the heuristic
    assert all(d["verify"]["errors"] == [] for d in designs)  # every design shown has passed the checker
    bounds = [e["point"][2] for e in events if e["type"] == "bound" and e["point"][2] is not None]
    assert bounds and bounds == sorted(bounds)  # the lower bound only climbs
    final = events[-1]["solution"]
    assert final["status"] == "Optimal" and final["cost_usd"] == costs[-1] == final["trace"][-1][1] == final["trace"][-1][2]
    assert final == c.post("/api/solve", json=body).json()  # one cache: the plain endpoint returns the streamed result
    assert [s["cost_usd"] for s in final["steps"]] == sorted(set(costs), reverse=True)  # kept for a replay: each design once
    assert final["steps"][0]["status"] == "Heuristic" and final["steps"][-1]["design"] == final["design"]
    again = c.post("/api/solve/stream", json=body).text.splitlines()
    assert len(again) == 1 and json.loads(again[0])["solution"]["trace"] == final["trace"]  # a solved case replays its trace


def test_a_stopped_solve_is_not_kept():
    from app.api.main import CACHE, SolveRequest, _solve
    key = SolveRequest(objective="lifetime", time_limit=5).model_dump_json()
    r = _solve(key, lambda e: True)
    assert r["status"] == "stopped" and key not in CACHE


def test_a_public_demo_caps_the_assistant_and_turns_away_solves_it_has_no_core_for(assistant, base, monkeypatch):
    import threading

    from app.api import main
    monkeypatch.setattr(main, "ASSIST_CAP", 1)
    monkeypatch.setattr(main, "ASKED", {"day": "", "n": 0})
    assert c.post("/api/assist", json={"instruction": "south feeder only"}).status_code == 200
    r = c.post("/api/assist", json={"instruction": "south feeder only"})
    assert r.status_code == 429 and "today's limit" in r.json()["detail"]

    monkeypatch.setattr(main, "SOLVING", threading.BoundedSemaphore(1))
    main.SOLVING.acquire()  # the one core is taken
    busy = c.post("/api/solve", json={"rules": {"min_size_mm2": 6}, "proof": False})
    assert busy.status_code == 429 and "busy" in busy.json()["detail"]
    assert c.post("/api/solve", json={}).status_code == 200  # an answer already held is still served


def test_the_same_rules_are_solved_once_whatever_order_the_runs_were_excluded_in():
    from app.api.main import Rules, SolveRequest, key_of
    a = SolveRequest(rules=Rules(banned_edges=[("R", "T1_3"), ("T0_3", "T0_4")]))
    b = SolveRequest(rules=Rules(banned_edges=[("T0_4", "T0_3"), ("T1_3", "R")]))
    assert key_of(a) == key_of(b)


def test_identical_requests_arriving_together_share_one_solve(monkeypatch):
    import threading
    import time

    from app.api import main
    runs = []

    def slow(key, progress):
        runs.append(key)
        time.sleep(0.3)
        main.CACHE[key] = {"status": "Optimal"}
        return main.CACHE[key]

    monkeypatch.setattr(main, "_run", slow)
    monkeypatch.setattr(main, "CACHE", {})
    got = []
    threads = [threading.Thread(target=lambda: got.append(main._solve("same"))) for _ in range(3)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert runs == ["same"] and got == [{"status": "Optimal"}] * 3 and not main.RUNNING


def test_a_design_edited_by_hand_gets_the_same_check_and_a_broken_tree_is_refused(base):
    arcs = [[a["from"], a["to"], a["size_mm2"]] for a in base["design"]["arcs"]]
    same = c.post("/api/check", json={"arcs": arcs}).json()
    assert same["status"] == "Manual" and same["verify"] == base["verify"] and same["bom"] == base["bom"]
    heavy = max(base["rows"], key=lambda r: r["current_a"])  # the riser feeder on the smallest cable cannot carry its load
    thin = c.post("/api/check", json={"arcs": [[a, b, 2.5 if (a, b) == (heavy["from"], heavy["to"]) else s] for a, b, s in arcs]}).json()
    assert any("exceeds" in e for e in thin["verify"]["errors"]) and thin["cost_usd"] < base["cost_usd"]
    assert c.post("/api/check", json={"arcs": arcs[1:]}).status_code == 422  # a load left without supply
    assert c.post("/api/check", json={"arcs": arcs + [arcs[0]]}).status_code == 422
    assert c.post("/api/check", json={"arcs": [["R", "nowhere", 4]]}).status_code == 422


def test_pinned_runs_are_kept_and_the_rest_is_optimised_around_them(base):
    fed = next(a for a in base["design"]["arcs"] if a["to"] == "OP4-P")
    other = next(n for e in c.get("/api/floors/office_floor").json()["edges"] if "OP4-P" in e[:2] for n in e[:2] if n not in ("OP4-P", fed["from"]))
    r = c.post("/api/solve", json={"rules": {"pinned": [[other, "OP4-P", None]]}}).json()  # the route, any size
    assert r["status"] == "Optimal" and r["verify"]["errors"] == []
    assert any(a["from"] == other and a["to"] == "OP4-P" for a in r["design"]["arcs"])
    assert r["cost_usd"] > base["cost_usd"]  # the solver had the cheaper drop and took it; pinned away, it pays
    feeder = next(a for a in base["design"]["arcs"] if a["from"] == "R")
    r = c.post("/api/solve", json={"rules": {"pinned": [["R", feeder["to"], 120]]}}).json()  # the size as well
    assert r["status"] == "Optimal" and {"from": "R", "to": feeder["to"], "size_mm2": 120} in r["design"]["arcs"]
    # A pinned run the rules cannot have is no design, said plainly; a run the floor does not have is bad input.
    cut = {"banned_edges": [["R", feeder["to"]]], "pinned": [["R", feeder["to"], None]]}  # excluded and pinned at once
    assert c.post("/api/solve", json={"rules": cut}).json()["design"] is None
    assert c.post("/api/solve", json={"rules": {"pinned": [["R", "XYZ", None]]}}).status_code == 422
    assert c.post("/api/solve", json={"rules": {"pinned": [["R", feeder["to"], 3]]}}).status_code == 422


def test_a_tray_drawn_by_hand_is_paid_for_when_a_cable_uses_it_and_refused_where_it_cannot_run(base):
    tray = [["T0_8", "T1_8"]]  # across the floor east of the core
    solve = lambda **rules: c.post("/api/solve", json={"rules": rules}).json()
    assert solve(new_trays=tray)["cost_usd"] == base["cost_usd"]  # dearer than the cable it saves: the solver leaves it bare
    cut = [["T1_7", "T1_8"], ["T1_9", "T1_10"]]  # the north tray blocked either side of the east bay
    assert solve(banned_edges=cut)["design"] is None
    r = solve(banned_edges=cut, new_trays=tray)
    assert r["status"] == "Optimal" and r["verify"]["errors"] == [] and r["tray_usd"] == 348.0  # 8.7 m at $40
    assert r["cost_usd"] == r["verify"]["cost_usd"]  # the solver and the independent check price the tray alike
    assert round(sum(b["cable_usd"] + b["install_usd"] for b in r["bom"]) + r["tray_usd"], 2) == r["cost_usd"]
    trays = lambda rules: c.post("/api/ifc", json={"rules": rules}).text.count("IFCCABLECARRIERSEGMENT(")
    assert trays({"banned_edges": cut, "new_trays": tray}) == trays({}) + 1  # the export carries the new tray
    options = c.get("/api/floors/office_floor").json()["tray_options"]
    assert options["T0_8|T1_8"] == {"m": 8.7, "why": None} and options["T0_6|T1_6"]["why"] == "Blocked by the core: Lifts"
    for bad, why in ((["T0_6", "T1_6"], "core"), (["T0_8", "T1_9"], "square"), (["T0_3", "T1_3"], "already"), (["R", "T0_1"], "junctions")):
        refused = c.post("/api/solve", json={"rules": {"new_trays": [bad]}})
        assert refused.status_code == 422 and why in refused.json()["detail"]
