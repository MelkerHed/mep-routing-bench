"""API tests: the app must return the solver's own numbers, reject bad input, and export a valid, traceable IFC."""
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
    board = m.by_type("IfcElectricDistributionBoard")[0]
    for s in segs:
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
