"""One structured-output Claude call, traced to Langfuse as a generation so Langfuse computes token cost natively."""
import json
import os

import anthropic
from langfuse import get_client

MODEL = os.environ.get("BENCH_MODEL", "claude-opus-5-5")
EFFORT = os.environ.get("BENCH_EFFORT", "medium")
# USD per 1M tokens (input, output). Used for effective_cost_per_pass; Langfuse also prices the trace itself.
# The environment reserves ANTHROPIC_API_KEY, so the bench reads its own name first.
API_KEY = os.environ.get("MEP_ANTHROPIC_API_KEY") or os.environ.get("ANTHROPIC_API_KEY")
PRICES = {"claude-opus-5-5": (4.0, 20.0), "claude-sonnet-5-5": (2.0, 10.0), "claude-haiku-5-5": (0.10, 0.50)}


def call(name: str, system: str, prompt: str, schema: dict, effort: str = EFFORT) -> tuple[dict, float]:
    """Returns (parsed JSON, USD spent). Raises on refusal or truncation rather than scoring a half answer."""
    with get_client().start_as_current_observation(as_type="generation", name=name, model=MODEL,
                                                   model_parameters={"effort": effort}, input=prompt) as gen:
        msg = anthropic.Anthropic(api_key=API_KEY).beta.messages.create(
            model=MODEL, max_tokens=16000, system=system,
            messages=[{"role": "user", "content": prompt}],
            output_config={"effort": effort, "format": {"type": "json_schema", "schema": schema}},
            betas=["server-side-fallback-2026-07-01"], fallbacks="default",
        )
        usage = {"input": msg.usage.input_tokens, "output": msg.usage.output_tokens}
        gen.update(output=[b.model_dump() for b in msg.content], usage_details=usage, model=msg.model)
        if msg.stop_reason in ("refusal", "max_tokens"):
            raise RuntimeError(f"{name}: stop_reason={msg.stop_reason}")
    pin, pout = PRICES.get(msg.model, PRICES[MODEL])
    usd = (usage["input"] * pin + usage["output"] * pout) / 1e6
    text = next(b.text for b in msg.content if b.type == "text")
    return json.loads(text), usd
