import copy

import pytest

from agent_pipeline import agent
from baselines.exact_milp import CUTS, solve
from bench.data import cases, floor, params
from bench.physics import swamee_jain
from bench.verify import verify


def test_swamee_jain_matches_colebrook_and_guards_range():
    assert swamee_jain(1e5, 1e-4) == pytest.approx(0.0185, abs=3e-4)  # Colebrook gives 0.01852
    with pytest.raises(ValueError):
        swamee_jain(2000, 1e-4)  # laminar


@pytest.mark.parametrize("case", cases(), ids=lambda c: c["id"])
def test_milp_optimum_passes_independent_verifier(case):
    p = params(case["truth"])
    r = solve(p)
    v = verify(p, r["design"])
    assert r["status"] == "Optimal" and v["errors"] == [] and v["cost_usd"] == pytest.approx(r["cost_usd"], abs=0.01)


def test_rules_only_make_the_optimum_dearer():
    z = {c["id"]: solve(params(c["truth"]))["cost_usd"] for c in cases()}
    assert z["clash"] > z["base"] and z["strict"] > z["base"]


def test_verifier_catches_undersized_and_banned_cable():
    c = {x["id"]: x for x in cases()}["clash"]
    p = params(c["truth"])
    design = copy.deepcopy(solve(params(c["truth"] | {"banned_edges": []}))["design"])
    for a in design["arcs"]:
        a["size_mm2"] = 2.5
    errors = " ".join(verify(p, design)["errors"])
    assert "exceeds" in errors and "banned" in errors


def test_agent_heals_a_missing_room():
    case = cases()[0]
    good = {"rooms": [{"id": k, **{f: v[f] for f in ("kw", "category")}} for k, v in floor()["rooms"].items()],
            **case["truth"]}
    bad = {**good, "rooms": good["rooms"][1:]}
    seen = []

    def fake_parse(_case, feedback):
        seen.append(feedback)
        return (bad if not feedback else good), 0.001

    out = agent.run(case, parse=fake_parse)
    assert out["iterations"] == 2 and "missing" in seen[1]
    assert verify(params(case["truth"]), out["design"])["errors"] == []


def test_paper_derivations_hold():
    from derivations import voltage_drop as d
    assert d.eq_1_3_phasor_split() and d.eq_1_5_holds() and d.eq_1_2_line_vs_phase_percent()


def test_cuts_keep_the_optimum_and_raise_the_lp_bound():
    for c in cases():
        p = params(c["truth"])
        assert solve(p)["cost_usd"] == pytest.approx(solve(p, cuts=frozenset())["cost_usd"], abs=0.01)
        assert solve(p, relax=True)["cost_usd"] > solve(p, relax=True, cuts=frozenset())["cost_usd"]


def test_one_flow_per_room_keeps_the_optimum_and_tightens_the_lp():
    mc = CUTS | {"mc"}
    for c in cases():
        p = params(c["truth"])
        r = solve(p, cuts=mc)
        assert r["cost_usd"] == pytest.approx(solve(p)["cost_usd"], abs=0.01)
        assert verify(p, r["design"])["errors"] == []
        assert solve(p, relax=True, cuts=mc)["cost_usd"] > solve(p, relax=True)["cost_usd"]


def test_formulation_derivations_hold():
    from derivations import formulation as d
    assert d.prop_1_cycle_telescopes() and d.prop_2_big_m_is_smallest_valid()


def test_lifetime_design_is_cheaper_to_own_and_bracketed():
    p = params(cases()[0]["truth"])
    build = verify(p, solve(p)["design"])
    r = solve(p, objective="lifetime")
    life = verify(p, r["design"])
    assert life["errors"] == [] and life["lifetime_usd"] < build["lifetime_usd"]
    assert r["bound_usd"] <= life["lifetime_usd"] <= r["bound_usd"] * 1.001  # tangents give a proven lower bound


def test_loss_w_matches_hand_calculation():
    from bench.physics import loss_w
    # 19.25 A on 50 m of 6 mm2: 3 x 19.25^2 x 1.25 x 3.08 ohm/km x 0.05 km = 214.0 W
    assert loss_w(19.25, 3.08, 50) == pytest.approx(214.0, abs=0.1)


def test_generated_floor_solves_and_verifies():
    from benchmark_data.scale import generate
    p = generate(3, 1)
    r = solve(p)
    assert len(p["rooms"]) == 12 and r["status"] == "Optimal" and verify(p, r["design"])["errors"] == []


def test_heuristic_is_feasible_and_never_beats_the_proven_optimum():
    from baselines import heuristic
    from benchmark_data.scale import generate
    for p in [params(c["truth"]) for c in cases()] + [generate(3, 1)]:
        h = heuristic.run(p)
        assert verify(p, h["design"])["errors"] == []
        assert h["cost_usd"] >= solve(p)["cost_usd"] - 0.01


def test_ifc_export_is_schema_valid_and_every_cable_traces_to_the_panel():
    import ifcopenshell
    import ifcopenshell.util.system as us
    import ifcopenshell.validate
    from benchmark_data.to_ifc import build
    f = ifcopenshell.open(str(build("base", "build")))
    log = ifcopenshell.validate.json_logger()
    ifcopenshell.validate.validate(f, log, express_rules=True)
    assert log.statements == []
    board = f.by_type("IfcElectricDistributionBoard")[0]
    for seg in f.by_type("IfcCableSegment"):
        e = seg
        for _ in range(20):
            if e == board:
                break
            (e,) = us.get_connected_from(e, flow_direction="SINK")
        assert e == board
