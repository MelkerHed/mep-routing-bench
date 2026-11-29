"""HTTP API for the cable design app. Thin: every number comes from the benchmark's own solver, verifier and IFC export.

uvicorn app.api.main:app --port 8000   (from the repo root; serves app/web/dist too once it is built)
"""
import json
from functools import lru_cache
from pathlib import Path
from typing import Literal

import networkx as nx
from fastapi import FastAPI, HTTPException
from fastapi.responses import Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from baselines.exact_milp import solve
from baselines.heuristic import run as heuristic
from benchmark_data.to_ifc import design_rows, model
from bench.verify import verify

ROOT = Path(__file__).resolve().parents[2]
FLOORS = {"office_floor": ROOT / "benchmark_data" / "office_floor.json"}


class Limits(BaseModel):  # IEC 60364-5-52 defaults
    lighting: float = Field(3.0, ge=0.5, le=10)
    power: float = Field(5.0, ge=0.5, le=10)


class Rules(BaseModel):
    banned_edges: list[tuple[str, str]] = Field(default_factory=list, max_length=200)
    min_size_mm2: float = Field(0, ge=0, le=120)
    vdrop_pct: Limits = Limits()


class SolveRequest(BaseModel):
    floor: str = "office_floor"
    rules: Rules = Rules()
    objective: Literal["build", "lifetime"] = "build"
    time_limit: float = Field(20, ge=1, le=60)
    proof: bool = True  # False: heuristic design only (well under a second), no optimality proof


@lru_cache(maxsize=4)
def floor(fid: str) -> dict:
    if fid not in FLOORS:
        raise HTTPException(404, f"unknown floor {fid}")
    return json.loads(FLOORS[fid].read_text())


def params(req: SolveRequest) -> dict:
    f = floor(req.floor)
    known = {frozenset(e[:2]) for e in f["edges"]}
    bad = [e for e in req.rules.banned_edges if frozenset(e) not in known]
    if bad:
        raise HTTPException(422, f"no such corridor edge: {bad[0][0]}-{bad[0][1]}")
    r = req.rules.model_dump()
    return {**f, **r, "banned_edges": [list(e) for e in r["banned_edges"]]}


@lru_cache(maxsize=64)
def _solve(key: str) -> dict:
    req = SolveRequest.model_validate_json(key)
    p = params(req)
    try:  # the heuristic sizes for build cost only, and gives up (raises) when rules disconnect the floor
        h = heuristic(p) if req.objective == "build" else None
    except (ValueError, LookupError, nx.NetworkXException):
        h = None
    if not req.proof:
        if not h or not h["design"]:
            return {"status": "pending", "design": None, "message": "The quick heuristic found nothing; waiting for the solver."}
        r = {**h, "status": "Heuristic", "bound_usd": None}
    else:
        try:
            r = solve(p, objective=req.objective, time_limit=req.time_limit, start=h["design"] if h and h["design"] else None)
        except Exception as e:  # a rule set the tree heuristic cannot satisfy reaches here too
            raise HTTPException(500, f"solver failed: {e}") from e
    if not r["design"]:
        return {"status": "infeasible" if r["status"] == "Infeasible" else r["status"], "design": None,
                "message": "No radial design meets these rules. Relax a voltage-drop limit or unban a corridor."}
    check = verify(p, r["design"])
    rows = design_rows(p, r["design"])
    drop_at = {row["to"]: row["drop_from_riser_pct"] for row in rows}
    loads = [{"id": n, **room, "drop_pct": round(drop_at[n], 3), "limit_pct": p["vdrop_pct"][room["category"]]}
             for n, room in p["rooms"].items()]
    bound = r.get("bound_usd")
    gap = None if bound is None or not r["cost_usd"] else max(0.0, (r["cost_usd"] - bound) / r["cost_usd"] * 100)
    return {"status": r["status"], "objective": req.objective, "cost_usd": r["cost_usd"], "bound_usd": bound,
            "gap_pct": None if gap is None else round(gap, 3), "solver_seconds": round(r["solver_seconds"], 2),
            "heuristic_cost_usd": h["cost_usd"] if h else None, "verify": check,
            "rows": [{k: (round(v, 3) if isinstance(v, float) else v) for k, v in row.items()} for row in rows],
            "loads": loads, "cable_m": round(sum(row["length_m"] for row in rows), 1), "design": r["design"]}


app = FastAPI(title="Cable design API", version="0.1.0")


@app.get("/api/health")
def health() -> dict:
    return {"ok": True}


@app.get("/api/floors")
def floors() -> list[dict]:
    return [{"id": k, "name": floor(k)["name"]} for k in FLOORS]


@app.get("/api/floors/{fid}")
def get_floor(fid: str) -> dict:
    return floor(fid)


@app.post("/api/solve")
def post_solve(req: SolveRequest) -> dict:
    params(req)  # validate before the cache so a bad edge is a 422, never a cached error
    return _solve(req.model_dump_json())


@app.post("/api/ifc")
def post_ifc(req: SolveRequest) -> Response:
    out = post_solve(req)
    if not out.get("design"):
        raise HTTPException(409, out.get("message", "no design"))
    f = floor(req.floor)
    spaces = [{"name": s["id"], "long_name": s["name"], "rect": (s["x"], s["y"], s["w"], s["d"]),
               "inset": 0.0 if s.get("corridor") else 0.1,
               "props": {"Area_m2": s["area_m2"], "Loads": ", ".join(s["loads"])} if s["loads"] else None}
              for s in f["spaces"]]
    m = model(params(req), out["design"], spaces, "Level 3")
    name = f"{req.floor}_{req.objective}.ifc"
    m.header.file_name.name = name
    return Response(m.to_string(), media_type="application/x-step",
                    headers={"Content-Disposition": f'attachment; filename="{name}"'})


DIST = ROOT / "app" / "web" / "dist"
if DIST.exists():
    app.mount("/", StaticFiles(directory=DIST, html=True), name="web")
