"""Pure LLM baseline: one prompt, the model routes and sizes directly. Expected to fail on physics and topology."""
import json

from bench import llm
from bench.data import floor

DESIGN_SCHEMA = {
    "type": "object", "additionalProperties": False, "required": ["arcs"],
    "properties": {"arcs": {"type": "array", "items": {
        "type": "object", "additionalProperties": False, "required": ["from", "to", "size_mm2"],
        "properties": {"from": {"type": "string"}, "to": {"type": "string"}, "size_mm2": {"type": "number"}}}}},
}

SYSTEM = "You are an electrical engineer designing above-ceiling feeder routing for one building floor."


def run(case: dict) -> dict:
    f = floor()
    graph = {k: f[k] for k in ("voltage_v", "power_factor", "riser", "install_usd_m", "nodes", "edges", "cables")}
    prompt = (
        "Design a single radial 3-phase feeder tree from the riser to every room, minimising installed cost "
        "(length x (cable cost + install cost)). Each arc must be a listed edge, directed away from the riser, "
        "with one cable size from the catalogue that carries the downstream current. Do not route through rooms. "
        "Meet the voltage-drop limits.\n\n"
        f"FLOOR JSON:\n{json.dumps(graph)}\n\nROOM DATA SHEET:\n{case['rds_text']}\n\nPLAYBOOK:\n{case['playbook_text']}"
    )
    design, usd = llm.call("pure_llm.design", SYSTEM, prompt, DESIGN_SCHEMA)
    return {"design": design, "ai_usd": usd, "solver_seconds": 0.0, "iterations": 1}
