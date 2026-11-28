import json
from pathlib import Path

DATA = Path(__file__).parent.parent / "benchmark_data"


def floor() -> dict:
    return json.loads((DATA / "floor_01.json").read_text())


def cases() -> list[dict]:
    return json.loads((DATA / "cases.json").read_text())


def params(rules: dict, rooms: dict | None = None) -> dict:
    """Solver/verifier input: the floor plus one rule set (truth, or what an agent parsed)."""
    f = floor()
    return {**f, **rules, "rooms": rooms if rooms is not None else f["rooms"]}
