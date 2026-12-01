# MEP routing benchmark

**Technical report:** [report/report.pdf](report/report.pdf) (12 pages, 51 references). Built from `report/report.qmd` with `quarto render report/report.qmd`; every table is computed from this code or read from `experiments/`.

A one-floor practice benchmark for automated electrical feeder routing and sizing. It compares three methods on the same golden cases:

| Method | What it does | File |
|---|---|---|
| Exact | MILP on HiGHS, gives the optimum Z* | `baselines/exact_milp.py` |
| Pure LLM | One prompt: route and size directly | `baselines/pure_llm.py` |
| Agent + solver | LLM transcribes the room data sheet and playbook, then MILP, verifier, feedback (up to 3 rounds) | `agent_pipeline/agent.py`, prompt in `agent_pipeline/SKILL.md` |

The LLM never does spatial math. Every design, the MILP's included, is checked by `bench/verify.py` against the **true** rules. The verifier is built on `networkx` and shares only `bench/physics.py` with the solver.

## Problem

`benchmark_data/floor_01.json` contains a riser, two corridors and 12 rooms. The data is made up for the demo. The task is to choose a radial tree of cable runs from the riser to every room, with a cable size per run, that minimises installed cost (length × (cable + install $/m)). The constraints:

- The cable must carry the downstream current: I = P / (√3 · V · pf), at 400 V three-phase.
- The voltage drop must stay within the limit, computed per IEC 60364-5-52 Annex G (see `paper/01-voltage-drop.qmd`). The default limit is IEC 60364-5-52 Table G.52.1, which sets 3% for lighting and 5% for other loads. The US NEC 210.19 gives the same figures only as a non-binding informational note.
- The design must follow the playbook rules: banned corridor segments (clashes), a minimum cable size, and tighter limits.

There are three cases in `benchmark_data/cases.json`: `base`, `clash` (S3 to S4 banned) and `strict` (6 mm² minimum, 2% limit).

`bench/physics.py` also has Darcy–Weisbach and Swamee–Jain for a later piping trade. Swamee–Jain raises an error outside 5,000 ≤ Re ≤ 10⁸ and 10⁻⁶ ≤ ε/D ≤ 10⁻², the range where it is valid.

## Run

```
pip install -r requirements.txt
python benchmark_data/make_floor.py        # regenerate data
pytest -q
python -m agent_pipeline.experiment exact   # exact | pure_llm | agent
```

The `pure_llm` and `agent` methods need an Anthropic key in `MEP_ANTHROPIC_API_KEY` (or `ANTHROPIC_API_KEY`). The default model and effort are set in `bench/llm.py`. Override them with `BENCH_MODEL` and `BENCH_EFFORT`.

With `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY` and `LANGFUSE_HOST` set, the run becomes a Langfuse experiment. Without them, it scores locally.

## Scores

| Score | Level | Meaning |
|---|---|---|
| `diagnostics_zero_errors` | item | 1 if the verifier finds nothing |
| `bom_cost_delta_usd` | item | Z_method − Z*, only for valid designs |
| `ai_cost_usd`, `solver_seconds`, `iterations` | item | spend and effort |
| `effective_cost_per_pass` | run | (AI $ + solver seconds × `COMPUTE_USD_PER_HOUR`) ÷ valid designs |

Langfuse also prices each LLM generation itself from the model and token usage.

## Results

First LLM run on the test floor, one run per case, scored by the verifier against the proven optimum Z* (`experiments/llm_baselines.json`):

| Case | Pure LLM | Agent + solver |
|---|---|---|
| base | valid, at Z* ($1,825) | valid, at Z* ($1,825) |
| clash | invalid: 2 rooms over the 3 % drop limit, $54 below Z* | valid, at Z* ($2,748) |
| strict | invalid: 2 rooms over the 2 % drop limit, $21 below Z* | valid, at Z* ($2,055) |
| AI cost, all three | $0.168 | $0.035 |

The pure LLM's two "cheaper" designs are cheaper only because they break the voltage-drop rule. Scaling, the heuristic with a proven bound, and the full write-up are in the [report](report/report.pdf).

## IFC export and 3D viewer

`benchmark_data/to_ifc.py` writes the test floor and a solved design to IFC4: rooms as `IfcSpace`, the panel as `IfcElectricDistributionBoard`, and each cable run as `IfcCableSegment` with its size, current and voltage drop as properties. Every cable has ports connected source to sink, and the panel and cables form one electrical `IfcDistributionSystem`, so an IFC tool can trace each room back to the panel. A test checks both files against the IFC4 schema and traces every cable to the panel. Two exports of the base case are in `benchmark_data/ifc/`: the design that is cheapest to build and the one that is cheapest to own. They open in FreeCAD or any IFC viewer.

`viewer/ifc-3d.html` shows the same model in 3D in the browser, and `viewer/floor-viewer.html` shows the wiring on the floor plan. Both are single files: download one and open it, or view it through [htmlpreview](https://htmlpreview.github.io/?https://github.com/MelkerHed/mep-routing-bench/blob/main/viewer/ifc-3d.html).

## The app

A browser app over the same solver, verifier and IFC export, on a realistic office floor
(`benchmark_data/office_floor.py`: 48 x 24 m plate, central core, ring corridor, ceiling trays, 32 circuits, 100 kW,
illustrative DEMO loads). Change a voltage-drop limit, the smallest cable, or double-click a tray to ban it, and the
design is re-solved live: a heuristic design appears in under a second, then the plan re-routes each time HiGHS
finds a cheaper one, while a small chart shows the proven lower bound climbing to meet the design's cost. Changing a
rule mid-solve stops the solver. Replay on the chart plays the finished solve back design by design, with the runs
each cheaper design dropped fading out in red. The plan and the 3D view colour cables by size, loading, voltage drop
or losses, and mark every run and load within 10 % of a limit. A room shows its loads, drops and feeding cables under
the pointer, and a click lights up everything that feeds it.
The 3D tab renders the exported IFC4 file itself with web-ifc, so it shows what Revit or Bonsai would open.

Edit turns the solver's design into one to change by hand: drag a load or a tray junction onto another run to supply
it from there, or drag a cable size from the palette onto a run. Each edit goes to the same independent checker
(`POST /api/check`) and comes back with its schedules, so the cost against the solver's design, the losses and any
overloaded run or missed voltage-drop limit show at once. While a drag is held over a target the checker's verdict on
it rides on the pointer, before the drop, and while something is held the rest of the app dims around the plan. A
place that cannot take it is marked red and says why (a loop, a load, an excluded run); with Strict placing on, a drop
that would break a rating or a voltage-drop limit is refused with the rule it breaks. Remove takes a cable out and
supplies its far end from the other run that leaves the fewest violations. Draw tray adds a tray between two junctions
square to each other and clear of the core (`rules.new_trays`): the solver may lay cable on it and pays $40 a metre for
it when it does, a DEMO figure, and the checker, the bill of materials and the IFC export carry it. Fix upsizes only
what the checker flagged. Solve the rest pins the runs
placed by hand (`rules.pinned`) in a scenario of its own, and the solver proves the optimum around them. Every edit
keeps the design one tree from the riser to every
load; Undo steps back, and the 3D view and the IFC export stay on the solver's design. Full screen leaves the drawing
with the key figures and the assistant on it. The sidebar, the result panel and the schedules resize by their edges
(arrow keys too), and the colour key opens from its chip; the browser remembers both.

Each set of rules is a scenario in the sidebar, saved in the browser and compared against the first one. The
assistant under the result takes an instruction in words ("no cable on the north feeder, lighting drop under 2 %") and a Claude
model writes the rules for a new scenario. It only writes rules, limited to tray runs and cable sizes that exist;
the solver designs and the independent checker verifies exactly as before. It needs `MEP_ANTHROPIC_API_KEY` (or
`ANTHROPIC_API_KEY`) in the server's environment and costs about two cents an instruction on the default model;
without a key the rest of the app works and the box reports that it is off.

    pip install -r requirements.txt
    cd app/web && npm ci && npm run build && cd ../..
    python -m uvicorn app.api.main:app --port 8000     # open http://localhost:8000

Tests: `pytest` (API, IFC schema and connectivity), `npm test` (unit), `npm run e2e` (Playwright end to end and axe).

As one container, for a public demo:

    docker build -t cable-design . && docker run -p 8000:8000 cable-design

The build solves the opening scenarios ahead (`app/api/seed.py`), because a small shared instance cannot prove one in
the time a visitor waits: measured with 0.1 CPU and 512 MB, a new rule gets its first design in about 7 s and stops
at the 20 s limit within 5 % of the bound; with 0.5 CPU it is 1 s and a proof in 19 s. `MAX_SOLVES` limits solves
running at once (the rest are told the server is busy) and `ASSIST_DAILY_CAP` limits the assistant's instructions a
day over all visitors.
