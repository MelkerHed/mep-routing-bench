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
