"""Solve the scenarios a visitor meets first and keep the answers, for a host too slow to prove one live.

SEED_FILE=seed.json python -m app.api.seed   (from the repo root, when the image is built; the API loads the file at start)
"""
import json
from pathlib import Path

from app.api.main import CACHE, SEED, Limits, Rules, SolveRequest, _solve, key_of

NORTH = [("R", "T1_3")]  # the north feeder: without it the heuristic's design is not the optimum, so the replay has a story
for req in [SolveRequest(), SolveRequest(objective="lifetime"), SolveRequest(rules=Rules(banned_edges=NORTH)),
            SolveRequest(rules=Rules(banned_edges=NORTH, vdrop_pct=Limits(lighting=2)))]:
    out = _solve(key_of(req))
    print(f'{out["status"]:>20}  ${out["cost_usd"]:,.2f}  {req.objective}  {req.rules.model_dump_json()}')
Path(SEED).write_text(json.dumps(CACHE))
