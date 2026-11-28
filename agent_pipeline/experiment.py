"""Run one method over the golden cases and score it, in Langfuse when keys are set, else locally.

    python -m agent_pipeline.experiment agent        # or: exact, pure_llm
"""
import os
import sys

from langfuse import Evaluation, get_client

from agent_pipeline import agent
from baselines import exact_milp, pure_llm
from bench.data import cases, params
from bench.verify import verify

COMPUTE_USD_PER_HOUR = float(os.environ.get("COMPUTE_USD_PER_HOUR", "0.10"))  # stand-in for one cloud vCPU


def exact_run(case: dict) -> dict:
    r = exact_milp.solve(params(case["truth"]))
    return {"design": r["design"], "ai_usd": 0.0, "solver_seconds": r["solver_seconds"], "iterations": 1}


METHODS = {"exact": exact_run, "pure_llm": pure_llm.run, "agent": agent.run}


def items() -> list[dict]:
    return [{"input": c, "expected_output": {"z_star_usd": exact_milp.solve(params(c["truth"]))["cost_usd"]},
             "metadata": {"case": c["id"]}} for c in cases()]


def spend(out: dict) -> float:
    return out["ai_usd"] + out["solver_seconds"] * COMPUTE_USD_PER_HOUR / 3600


def score(*, input, output, expected_output, **_) -> list[Evaluation]:
    """Always verified against the TRUE rules, never the rules the method parsed."""
    v = verify(params(input["truth"]), output["design"]) if output["design"] else {"errors": ["no design"], "cost_usd": None}
    ok = not v["errors"]
    evals = [Evaluation(name="diagnostics_zero_errors", value=1.0 if ok else 0.0, comment="; ".join(v["errors"])[:500]),
             Evaluation(name="ai_cost_usd", value=output["ai_usd"]),
             Evaluation(name="solver_seconds", value=output["solver_seconds"]),
             Evaluation(name="iterations", value=output["iterations"])]
    if ok:  # a cost delta on an invalid design would reward cutting corners
        evals.append(Evaluation(name="bom_cost_delta_usd", value=round(v["cost_usd"] - expected_output["z_star_usd"], 2)))
    return evals


def effective_cost_per_pass(*, item_results, **_) -> Evaluation:
    passes = sum(e.value for r in item_results for e in r.evaluations if e.name == "diagnostics_zero_errors")
    total = sum(spend(r.output) for r in item_results if r.output)
    return Evaluation(name="effective_cost_per_pass", value=total / passes if passes else float("inf"),
                      comment=f"{passes:.0f}/{len(item_results)} valid, ${total:.4f} spent")


def main(method: str) -> None:
    task = METHODS[method]
    data = items()
    if os.environ.get("LANGFUSE_PUBLIC_KEY"):
        result = get_client().run_experiment(
            name=f"mep-routing-{method}", data=data, task=lambda *, item, **_: task(item["input"]),
            evaluators=[score], run_evaluators=[effective_cost_per_pass],
            metadata={"model": agent.llm.MODEL, "effort": agent.llm.EFFORT, "skill_version": agent.SKILL_VERSION})
        print(result.format())
        get_client().flush()
        return
    print(f"LANGFUSE_PUBLIC_KEY not set: scoring {method} locally.")
    total, passes = 0.0, 0
    for it in data:
        out = task(it["input"])
        evals = {e.name: e for e in score(input=it["input"], output=out, expected_output=it["expected_output"])}
        passes += int(evals["diagnostics_zero_errors"].value)
        total += spend(out)
        delta = evals.get("bom_cost_delta_usd")
        print(f"{it['metadata']['case']:8} pass={evals['diagnostics_zero_errors'].value:.0f} "
              f"delta={delta.value if delta else '-'} iters={out['iterations']} {evals['diagnostics_zero_errors'].comment}")
    print(f"effective_cost_per_pass = {total / passes if passes else float('inf'):.6f} USD ({passes}/{len(data)} valid)")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "exact")
