"""HTTP API for the cable design app. Thin: every number comes from the benchmark's own solver, verifier and IFC export.

uvicorn app.api.main:app --port 8000   (from the repo root; serves app/web/dist too once it is built)
"""
import asyncio
import json
import os
import queue
import threading
import time
from functools import lru_cache
from pathlib import Path
from typing import Literal

import networkx as nx
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from baselines.exact_milp import solve
from baselines.heuristic import run as heuristic
from benchmark_data.to_ifc import design_rows, model
from bench import llm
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
    # Runs placed by hand that every design must keep: from, to, and the size when that was chosen too.
    pinned: list[tuple[str, str, float | None]] = Field(default_factory=list, max_length=400)
    # Trays drawn by hand between two tray junctions. One costs its length when a cable is laid on it, else nothing.
    new_trays: list[tuple[str, str]] = Field(default_factory=list, max_length=12)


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
    f = json.loads(FLOORS[fid].read_text())
    # Where a tray could be drawn across the floor, and why not where it cannot: the app asks nothing else.
    ways = sorted(n for n, v in f["nodes"].items() if v["kind"] == "waypoint")
    f["tray_options"] = {f"{a}|{b}": {"m": tray_m(f, a, b), "why": why} for a in ways for b in ways if a < b
                         for why in [tray_refusal(f, a, b)] if why not in (SQUARE, TAKEN)}
    return f


SQUARE, TAKEN = "Trays run square to the grid", "A tray runs there already"


def tray_m(f: dict, a: str, b: str) -> float:
    return round(abs(f["nodes"][a]["x"] - f["nodes"][b]["x"]) + abs(f["nodes"][a]["y"] - f["nodes"][b]["y"]), 1)


def tray_refusal(f: dict, a: str, b: str) -> str | None:
    """Why a new tray cannot run between two nodes, in words for the person drawing it; None when it can."""
    n = f["nodes"]
    if a == b or any(n.get(v, {}).get("kind") != "waypoint" for v in (a, b)):
        return "A tray runs between two tray junctions"
    (x0, x1), (y0, y1) = sorted((n[a]["x"], n[b]["x"])), sorted((n[a]["y"], n[b]["y"]))
    if x0 != x1 and y0 != y1:
        return SQUARE
    on = lambda v: x0 <= v["x"] <= x1 and y0 <= v["y"] <= y1
    if any(frozenset(e[:2]) == {a, b} for e in f["edges"]) or any(on(v) for k, v in n.items() if k not in (a, b) and v["kind"] == "waypoint"):
        return TAKEN
    for s in f["spaces"]:  # the walls of the core count: a tray does not run through a shaft or along its face
        if s["kind"] == "core" and x1 >= s["x"] and x0 <= s["x"] + s["w"] and y1 > s["y"] and y0 < s["y"] + s["d"]:
            return f"Blocked by the core: {s['name']}"
    return None


def with_trays(f: dict, new: list) -> dict:
    """The floor with the trays drawn by hand: each a straight run, priced once (extra_usd) when a cable is laid on it."""
    if not new:
        return f
    edges, routes, trays, extra = list(f["edges"]), dict(f["routes"]), list(f["trays"]), {}
    for a, b in new:
        why = tray_refusal({**f, "edges": edges}, a, b)
        if why:
            raise HTTPException(422, f"No tray from {a} to {b}: {why}")
        k, m = "|".join(sorted((a, b))), tray_m(f, a, b)
        routes[k] = [[f["nodes"][a]["x"], f["nodes"][a]["y"]], [f["nodes"][b]["x"], f["nodes"][b]["y"]]]
        edges.append([a, b, m]); trays.append(routes[k]); extra[k] = round(m * f["tray_usd_m"], 2)
    return {**f, "edges": edges, "routes": routes, "trays": trays, "extra_usd": extra}


def params(req) -> dict:  # a SolveRequest or a CheckRequest: a floor and its rules
    f = with_trays(floor(req.floor), req.rules.new_trays)
    known = {frozenset(e[:2]) for e in f["edges"]}
    bad = [e for e in req.rules.banned_edges if frozenset(e) not in known]
    if bad:
        raise HTTPException(422, f"no such tray run: {bad[0][0]}-{bad[0][1]}")
    sizes = {c["size_mm2"] for c in f["cables"]}
    pins = req.rules.pinned
    if any(frozenset((a, b)) not in known or s not in sizes | {None} for a, b, s in pins) or len({b for _, b, _ in pins}) < len(pins):
        raise HTTPException(422, "A pinned run is not a run or a cable size of this floor, or a node is pinned to two supplies.")
    r = req.rules.model_dump()
    return {**f, **r, "banned_edges": [list(e) for e in r["banned_edges"]]}


CACHE: dict[str, dict] = {}  # request JSON -> result. A dict, not lru_cache, so a streamed solve fills it too.
SEED = os.environ.get("SEED_FILE")  # answers solved ahead by app.api.seed, for a host too slow to prove one live
if SEED and Path(SEED).exists():
    CACHE.update(json.loads(Path(SEED).read_text()))
SEEDED = frozenset(CACHE)
SOLVING = threading.BoundedSemaphore(int(os.environ.get("MAX_SOLVES", "4")))  # a solve holds a core: past this, say busy
LOCK, RUNNING = threading.Lock(), {}  # request JSON -> an event set when its solve ends, so identical requests share one
ASSIST_CAP = int(os.environ.get("ASSIST_DAILY_CAP", "0"))  # instructions a day over all visitors, for a public demo. 0: no cap
ASKED = {"day": "", "n": 0}


def key_of(req: SolveRequest) -> str:
    """The cache key: the request with its excluded, pinned and new runs in one order, so one set of rules is solved once."""
    runs = sorted(tuple(sorted(e)) for e in req.rules.banned_edges)
    trays = sorted(tuple(sorted(e)) for e in req.rules.new_trays)
    return req.model_copy(update={"rules": req.rules.model_copy(update={"banned_edges": runs, "pinned": sorted(req.rules.pinned), "new_trays": trays})}).model_dump_json()


def package(p: dict, req, r: dict, h: dict | None, trace: list) -> dict:
    """A design as the app shows it: checked by the verifier, with its schedule, loads and bill of materials."""
    check = verify(p, r["design"])
    rows = design_rows(p, r["design"])
    drop_at = {row["to"]: row["drop_from_riser_pct"] for row in rows}
    loads = [{"id": n, **room, "drop_pct": round(drop_at[n], 3), "limit_pct": p["vdrop_pct"][room["category"]]}
             for n, room in p["rooms"].items()]
    cab = {c["size_mm2"]: c for c in p["cables"]}
    bom = [{"size_mm2": s, "length_m": round(L, 1), "cable_usd": round(L * cab[s]["cost_usd_m"], 2),
            "install_usd": round(L * p["install_usd_m"], 2), "runs": n}
           for s in sorted({row["size_mm2"] for row in rows})
           for L, n in [(sum(x["length_m"] for x in rows if x["size_mm2"] == s), sum(x["size_mm2"] == s for x in rows))]]
    for i, row in enumerate(sorted(rows, key=lambda x: (-x["current_a"], x["from"], x["to"])), 1):
        row["ref"] = f"C{i:02d}"  # heaviest feeder first, the way a cable schedule is read
    extra = p.get("extra_usd", {})
    tray = round(sum(extra.get("|".join(sorted((row["from"], row["to"]))), 0.0) for row in rows), 2)
    bound = r.get("bound_usd")
    gap = None if bound is None or not r["cost_usd"] else max(0.0, (r["cost_usd"] - bound) / r["cost_usd"] * 100)
    return {"status": r["status"], "objective": req.objective, "cost_usd": r["cost_usd"], "bound_usd": bound,
            "gap_pct": None if gap is None else round(gap, 3), "solver_seconds": round(r["solver_seconds"], 2),
            "heuristic_cost_usd": h["cost_usd"] if h else None, "verify": check,
            "rows": [{k: (round(v, 3) if isinstance(v, float) else v) for k, v in row.items()} for row in rows],
            "loads": loads, "bom": bom, "tray_usd": tray, "cable_m": round(sum(row["length_m"] for row in rows), 1), "design": r["design"],
            "trace": trace}


def _solve(key: str, progress=None) -> dict:
    """progress(event) hears each design the solver finds and each bound sample; True from it stops the solve.
    Every proved result keeps its trace ([seconds, cost, bound] samples) and its steps (each design on the way), so a
    cached answer can still show and replay the solve."""
    while True:
        with LOCK:
            if key in CACHE:
                return CACHE[key]
            other = RUNNING.get(key)
            if other is None:
                if not SOLVING.acquire(blocking=False):
                    raise HTTPException(429, "The server is busy with other solves. Try again in a few seconds.")
                mine = RUNNING[key] = threading.Event()
                break
        other.wait()  # the same rules are being solved for someone else: take that answer, or solve if it was not kept
    try:
        return _run(key, progress)
    finally:
        with LOCK:
            del RUNNING[key]
        mine.set()
        SOLVING.release()


def _run(key: str, progress) -> dict:
    req = SolveRequest.model_validate_json(key)
    p = params(req)
    try:  # the heuristic gives up (raises) when rules disconnect the floor
        quick = heuristic(p, req.objective)
    except (ValueError, LookupError, nx.NetworkXException):
        quick = None
    # Under the lifetime objective its cost is the true lifetime cost, the solver's a tangent under-estimate of it:
    # the design starts the solver and is shown first, but the two figures are not one series to report.
    h = quick if req.objective == "build" else None
    trace: list = []
    steps: list = []  # each design on the way, cheapest last: what a replay of the solve shows
    stopped = False

    def step(r: dict) -> dict | None:
        """The design packaged for the app if it is the first or cheaper than the last one shown, else None."""
        runs = lambda d: {(a["from"], a["to"], a["size_mm2"]) for a in d["arcs"]}  # noqa: E731
        if steps and (r["cost_usd"] >= steps[-1]["cost_usd"] or runs(r["design"]) == runs(steps[-1]["design"])):
            return None
        steps.append(package(p, req, r, h, []))
        return steps[-1]

    if not req.proof:
        if not quick or not quick["design"]:
            return {"status": "pending", "design": None, "message": "The quick heuristic found nothing; waiting for the solver."}
        r = {**quick, "status": "Heuristic", "bound_usd": None}
    else:
        first = step({**quick, "status": "Heuristic", "bound_usd": None}) if quick and quick["design"] else None
        if progress and first:
            progress({"type": "design", "solution": first})

        def hear(e: dict) -> bool:
            nonlocal stopped
            trace.append([e["seconds"], e["cost_usd"], e["bound_usd"]])
            found = "design" in e and step({**e, "status": "Improving", "solver_seconds": e["seconds"]})
            if progress:
                stopped = bool(progress({"type": "design", "solution": found} if found else {"type": "bound", "point": trace[-1]}))
            return stopped

        try:
            # "Keep solving": a longer solve starts from what the 20 s one for the same rules ended on.
            prior = CACHE.get(key_of(req.model_copy(update={"time_limit": 20}))) if req.time_limit > 20 else None
            start = prior["design"] if prior and prior.get("design") else quick["design"] if quick and quick["design"] else None
            r = solve(p, objective=req.objective, time_limit=req.time_limit, start=start, progress=hear)
        except Exception as e:  # a rule set the tree heuristic cannot satisfy reaches here too
            raise HTTPException(500, f"solver failed: {e}") from e
    if stopped:
        return {"status": "stopped", "design": None, "message": "The solve was stopped."}
    if not r["design"]:
        out = {"status": "infeasible" if r["status"] == "Infeasible" else r["status"], "design": None,
               "message": "No radial design meets these rules. Relax a voltage-drop limit, allow an excluded tray run or unpin a run."}
    else:
        if trace:  # close the trace on the final answer, so the chart ends where the result does
            trace.append([round(r["solver_seconds"], 2), r["cost_usd"], r.get("bound_usd")])
        out = {**package(p, req, r, h, trace), "steps": steps}
    if len(CACHE) >= 64 + len(SEEDED):
        CACHE.pop(next(k for k in CACHE if k not in SEEDED))
    CACHE[key] = out
    return out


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
    return _solve(key_of(req))


@app.post("/api/solve/stream")
async def post_solve_stream(req: SolveRequest, request: Request) -> StreamingResponse:
    """The same solve as /api/solve, told as it happens. One JSON object per line: {"type": "design", "solution"} for
    the heuristic and for each cheaper design, {"type": "bound", "point": [seconds, cost, bound]} about ten times a
    second, then {"type": "done", "solution"}. Closing the connection stops the solver."""
    params(req)
    key = key_of(req)

    async def events():
        if key in CACHE:
            yield json.dumps({"type": "done", "solution": CACHE[key]}) + "\n"
            return
        q: queue.SimpleQueue = queue.SimpleQueue()
        gone = threading.Event()

        def work():
            try:
                q.put({"type": "done", "solution": _solve(key, lambda e: q.put(e) or gone.is_set())})
            except Exception as e:
                q.put({"type": "error", "detail": str(getattr(e, "detail", e))})

        threading.Thread(target=work, daemon=True).start()
        try:
            while not await request.is_disconnected():
                try:
                    e = q.get_nowait()
                except queue.Empty:
                    await asyncio.sleep(0.03)
                    continue
                yield json.dumps(e) + "\n"
                if e["type"] in ("done", "error"):
                    return
        finally:
            gone.set()

    return StreamingResponse(events(), media_type="application/x-ndjson", headers={"X-Accel-Buffering": "no"})


@app.post("/api/ifc")
def post_ifc(req: SolveRequest) -> Response:
    # No feasible design still exports the building and its trays, so the 3D view has something to show.
    design = post_solve(req).get("design") or {"arcs": []}
    f = params(req)  # with any tray drawn by hand, so the export shows it
    spaces = [{"name": s["id"], "long_name": s["name"], "rect": (s["x"], s["y"], s["w"], s["d"]),
               "inset": 0.0 if s.get("corridor") else 0.1,
               "props": {"Area_m2": s["area_m2"], "Loads": ", ".join(s["loads"])} if s["loads"] else None}
              for s in f["spaces"]]
    m = model(f, design, spaces, "Level 3", arch=f)
    name = f"{req.floor}_{req.objective}.ifc"
    m.header.file_name.name = name
    return Response(m.to_string(), media_type="application/x-step",
                    headers={"Content-Disposition": f'attachment; filename="{name}"'})


class CheckRequest(BaseModel):
    floor: str = "office_floor"
    rules: Rules = Rules()
    objective: Literal["build", "lifetime"] = "build"
    arcs: list[tuple[str, str, float]] = Field(max_length=400)  # from, to, size in mm2


@app.post("/api/check")
def post_check(req: CheckRequest) -> dict:
    """A design drawn by hand, put through the same independent check and schedules as one of the solver's."""
    p = params(req)
    known, sizes = {frozenset(e[:2]) for e in p["edges"]}, {c["size_mm2"] for c in p["cables"]}
    if any(frozenset((a, b)) not in known or s not in sizes for a, b, s in req.arcs) or len({(a, b) for a, b, _ in req.arcs}) < len(req.arcs):
        raise HTTPException(422, "The design uses a run or a cable size this floor does not have, or a run twice.")
    design = {"arcs": [{"from": a, "to": b, "size_mm2": s} for a, b, s in req.arcs]}
    check = verify(p, design)
    if check["max_vdrop_pct"] is None:  # not one tree from the riser to every load, so there are no currents to schedule
        raise HTTPException(422, check["errors"][-1])
    cost = check.get("lifetime_usd", check["cost_usd"]) if req.objective == "lifetime" else check["cost_usd"]
    return package(p, req, {"design": design, "status": "Manual", "cost_usd": cost, "solver_seconds": 0}, None, [])


class AssistRequest(BaseModel):
    floor: str = "office_floor"
    instruction: str = Field(min_length=3, max_length=500)
    rules: Rules = Rules()
    objective: Literal["build", "lifetime"] = "build"


ASSIST_SYSTEM = """You turn an electrical engineer's instruction into design rules for a cable-routing solver.

The solver, not you, designs the cables: it finds the cheapest radial layout that meets the rules, and an independent
checker verifies it. Your whole job is to say which rules the instruction changes. The rules are:
- objective: "build" (cable plus installation cost) or "lifetime" (build cost plus 25 years of energy losses).
- lighting_drop_pct and power_drop_pct: the voltage-drop limit for each circuit type, 0.5 to 10 percent.
- min_size_mm2: the smallest cable the solver may use, 0 for any size, otherwise one of the catalogue sizes.
- banned_runs: tray runs the solver must not use, by id from the list you are given.

Return the complete rule set after the change: copy every current value the instruction does not touch. A request
to undo or allow something removes it from banned_runs. On the plan north is up, so north is larger y and east is
larger x. When the instruction asks for something these rules cannot express (a material, a specific cable for one
circuit, moving a room), leave the rules as they are and say what you could not do in `unsupported`; otherwise set
`unsupported` to an empty string. `name` is a two-to-four-word title for the resulting scenario, in sentence case. `summary` is one
short plain sentence saying only what changed, with the numbers and without node ids, and it calls a banned run an
excluded tray run, the app's word for it."""


def assist_schema(f: dict, runs: list[str]) -> dict:
    props = {
        "name": {"type": "string"}, "summary": {"type": "string"}, "unsupported": {"type": "string"},
        "objective": {"type": "string", "enum": ["build", "lifetime"]},
        "lighting_drop_pct": {"type": "number"}, "power_drop_pct": {"type": "number"},
        "min_size_mm2": {"type": "number", "enum": [0, *(c["size_mm2"] for c in f["cables"])]},
        "banned_runs": {"type": "array", "items": {"type": "string", "enum": runs}},
    }
    return {"type": "object", "properties": props, "required": list(props), "additionalProperties": False}


def brief(f: dict) -> tuple[str, dict[str, tuple[str, str]]]:
    """The floor in words the model can map an instruction onto, and the tray runs it may name."""
    n, runs, lines = f["nodes"], {}, []
    for a, b, length in f["edges"]:
        if "room" in (n[a]["kind"], n[b]["kind"]):
            continue  # a drop to a load is not a tray run; the app does not let a user exclude one either
        runs[f"{a}|{b}"] = (a, b)
        where = "riser feeder" if f["riser"] in (a, b) else "east-west tray" if n[a]["y"] == n[b]["y"] else "north-south link"
        lines.append(f'{a}|{b}: {where}, ({n[a]["x"]}, {n[a]["y"]}) to ({n[b]["x"]}, {n[b]["y"]}), {length} m')
    rooms = [f'{s["id"]} {s["name"]}: x {s["x"]} to {s["x"] + s["w"]}, y {s["y"]} to {s["y"] + s["d"]}' for s in f["spaces"]]
    text = (f'Floor plate {f["plate"]["w"]} m east-west by {f["plate"]["d"]} m north-south, coordinates in metres from the '
            f'south-west corner. Riser panel at ({n[f["riser"]]["x"]}, {n[f["riser"]]["y"]}).\n\nTray runs:\n' + "\n".join(lines)
            + "\n\nRooms:\n" + "\n".join(rooms)
            + "\n\nCable sizes, mm2: " + ", ".join(str(c["size_mm2"]) for c in f["cables"]))
    return text, runs


@app.post("/api/assist")
def post_assist(req: AssistRequest) -> dict:
    """Words in, rules out. The reply is validated like any hand-entered rule set before the app may solve it."""
    if not llm.API_KEY:
        raise HTTPException(503, "The assistant is not set up on this server (MEP_ANTHROPIC_API_KEY is missing).")
    if ASSIST_CAP:
        today = time.strftime("%Y-%m-%d", time.gmtime())
        if ASKED["day"] != today:
            ASKED.update(day=today, n=0)
        if ASKED["n"] >= ASSIST_CAP:
            raise HTTPException(429, "The assistant has reached today's limit on this demo. The rules on the left still work.")
        ASKED["n"] += 1
    f = with_trays(floor(req.floor), req.rules.new_trays)
    text, runs = brief(f)
    cur = req.rules
    prompt = (f"{text}\n\nCurrent rules:\n" + json.dumps({
        "objective": req.objective, "lighting_drop_pct": cur.vdrop_pct.lighting, "power_drop_pct": cur.vdrop_pct.power,
        "min_size_mm2": cur.min_size_mm2, "banned_runs": [k for k, pair in runs.items() if frozenset(pair) in {frozenset(e) for e in cur.banned_edges}],
    }) + f"\n\nInstruction from the engineer:\n<instruction>\n{req.instruction}\n</instruction>")
    try:
        out, usd = llm.call("app-assist", ASSIST_SYSTEM, prompt, assist_schema(f, list(runs)), effort="low")
    except Exception as e:  # a refusal, a truncation, or the API itself: the rules stay as they were
        raise HTTPException(502, f"The assistant did not answer: {e}") from e
    try:
        rules = Rules(banned_edges=[runs[k] for k in dict.fromkeys(out["banned_runs"])], min_size_mm2=out["min_size_mm2"],
                      vdrop_pct=Limits(lighting=out["lighting_drop_pct"], power=out["power_drop_pct"]), new_trays=cur.new_trays)
    except (ValueError, KeyError) as e:
        raise HTTPException(422, f"The assistant proposed rules the solver does not accept: {e}") from e
    return {"rules": rules.model_dump(), "objective": out["objective"], "name": out["name"][:40], "summary": out["summary"][:300],
            "unsupported": out["unsupported"][:300], "cost_usd": round(usd, 5), "model": llm.MODEL}


DIST = ROOT / "app" / "web" / "dist"
if DIST.exists():
    app.mount("/", StaticFiles(directory=DIST, html=True), name="web")
