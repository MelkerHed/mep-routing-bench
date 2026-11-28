"""Agent + solver pipeline: LLM transcribes RDS + playbook -> MILP solves -> verifier checks -> feedback, up to MAX_ITER."""
import hashlib
from pathlib import Path

from baselines.exact_milp import solve
from bench import llm
from bench.data import floor, params
from bench.verify import verify

MAX_ITER = 3
SKILL = (Path(__file__).parent / "SKILL.md").read_text()
SKILL_VERSION = hashlib.sha256(SKILL.encode()).hexdigest()[:8]

PARSE_SCHEMA = {
    "type": "object", "additionalProperties": False,
    "required": ["rooms", "banned_edges", "min_size_mm2", "vdrop_pct"],
    "properties": {
        "rooms": {"type": "array", "items": {
            "type": "object", "additionalProperties": False, "required": ["id", "kw", "category"],
            "properties": {"id": {"type": "string"}, "kw": {"type": "number"},
                           "category": {"type": "string", "enum": ["lighting", "power"]}}}},
        "banned_edges": {"type": "array", "items": {"type": "array", "items": {"type": "string"}}},
        "min_size_mm2": {"type": "number"},
        "vdrop_pct": {"type": "object", "additionalProperties": False, "required": ["lighting", "power"],
                      "properties": {"lighting": {"type": "number"}, "power": {"type": "number"}}},
    },
}


def llm_parse(case: dict, feedback: str) -> tuple[dict, float]:
    prompt = f"ROOM DATA SHEET:\n{case['rds_text']}\n\nPLAYBOOK:\n{case['playbook_text']}"
    if feedback:
        prompt += f"\n\nYOUR PREVIOUS PARSE WAS REJECTED:\n{feedback}"
    return llm.call("agent.parse", SKILL, prompt, PARSE_SCHEMA)


def check_parse(parsed: dict) -> list[str]:
    """Catch transcription errors before spending a solve on them."""
    f = floor()
    edges = {frozenset(e[:2]) for e in f["edges"]}
    got = {r["id"] for r in parsed["rooms"]}
    problems = [f"room {r} missing" for r in sorted(set(f["rooms"]) - got)]
    problems += [f"room {r} is not on this floor" for r in sorted(got - set(f["rooms"]))]
    problems += [f"room {r['id']}: load must be positive" for r in parsed["rooms"] if r["kw"] <= 0]
    problems += [f"banned edge {e} is not a corridor segment" for e in parsed["banned_edges"]
                 if len(e) != 2 or frozenset(e) not in edges]
    return problems


def run(case: dict, parse=llm_parse) -> dict:
    feedback, ai_usd, solver_s, design = "", 0.0, 0.0, None
    for it in range(1, MAX_ITER + 1):
        parsed, usd = parse(case, feedback)
        ai_usd += usd
        if problems := check_parse(parsed):
            feedback = "\n".join(problems)
            continue
        rooms = {r["id"]: {"kw": r["kw"], "category": r["category"]} for r in parsed["rooms"]}
        p = params({k: parsed[k] for k in ("banned_edges", "min_size_mm2", "vdrop_pct")}, rooms)
        r = solve(p)
        solver_s += r["solver_seconds"]
        if r["design"] is None:
            feedback = f"The solver found no feasible design ({r['status']}) under your parameters."
            continue
        design = r["design"]
        if errors := verify(p, design)["errors"]:
            feedback = "Verifier errors:\n" + "\n".join(errors)
            continue
        break
    return {"design": design, "ai_usd": ai_usd, "solver_seconds": solver_s, "iterations": it, "skill_version": SKILL_VERSION}
