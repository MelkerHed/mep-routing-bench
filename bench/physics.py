"""Engineering equations. Deterministic; the LLM never computes these."""
import math

G = 9.81


def current_a(kw: float, voltage_v: float, pf: float) -> float:
    """Balanced 3-phase line current: I = P / (sqrt(3) V pf)."""
    return kw * 1000 / (math.sqrt(3) * voltage_v * pf)


def vdrop_v(current: float, r_ohm_km: float, length_m: float) -> float:
    """3-phase line-to-line drop, resistive part only: dV = sqrt(3) I R L. Reactance ignored (small below ~50 mm2)."""
    return math.sqrt(3) * current * r_ohm_km * length_m / 1000


def swamee_jain(re: float, rel_roughness: float) -> float:
    """Darcy friction factor. Valid only for 5e3 <= Re <= 1e8 and 1e-6 <= eps/D <= 1e-2 (Swamee & Jain 1976)."""
    if not (5e3 <= re <= 1e8 and 1e-6 <= rel_roughness <= 1e-2):
        raise ValueError(f"Swamee-Jain out of range: Re={re:.3g}, eps/D={rel_roughness:.3g}")
    return 0.25 / math.log10(rel_roughness / 3.7 + 5.74 / re**0.9) ** 2


def darcy_head_loss_m(f: float, length_m: float, diameter_m: float, velocity_m_s: float) -> float:
    """Darcy-Weisbach: h_f = f (L/D) v^2 / (2g)."""
    return f * length_m / diameter_m * velocity_m_s**2 / (2 * G)
