"""Engineering equations. Deterministic; the LLM never computes these."""
import math

G = 9.81


def current_a(kw: float, voltage_v: float, pf: float) -> float:
    """Balanced 3-phase line current: I = P / (sqrt(3) V pf)."""
    return kw * 1000 / (math.sqrt(3) * voltage_v * pf)


# IEC 60364-5-52 Annex G (G.52): u = b (rho1 L/S cos phi + lambda L sin phi) I_B, rho1 = 1.25 rho20, lambda = 0.08 mOhm/m.
HOT_FACTOR = 1.25
LAMBDA_OHM_M = 0.08e-3


def vdrop_pct(current: float, r20_ohm_km: float, length_m: float, cos_phi: float, u0_v: float) -> float:
    """Eq. (1.6) in paper/01-voltage-drop.qmd. Three-phase (b = 1), as a percentage of the phase voltage U0."""
    sin_phi = math.sqrt(1 - cos_phi**2)
    u = current * (HOT_FACTOR * r20_ohm_km / 1000 * length_m * cos_phi + LAMBDA_OHM_M * length_m * sin_phi)
    return 100 * u / u0_v


def loss_w(current: float, r20_ohm_km: float, length_m: float) -> float:
    """Eq. (2.8): Joule loss of a balanced 3-phase cable, P = 3 I^2 R, with R at operating temperature."""
    return 3 * current**2 * HOT_FACTOR * r20_ohm_km / 1000 * length_m


def annuity_factor(rate: float, years: int) -> float:
    """Eq. (2.9): present value of 1 per year for `years` years at discount `rate`."""
    return (1 - (1 + rate) ** -years) / rate


def loss_usd_per_w(econ: dict) -> float:
    """Present value in $ of 1 W of peak loss: hours at peak-equivalent loss x price x annuity factor."""
    return econ["loss_hours_per_year"] / 1000 * econ["energy_usd_kwh"] * annuity_factor(econ["discount_rate"], econ["years"])


def swamee_jain(re: float, rel_roughness: float) -> float:
    """Darcy friction factor. Valid only for 5e3 <= Re <= 1e8 and 1e-6 <= eps/D <= 1e-2 (Swamee & Jain 1976)."""
    if not (5e3 <= re <= 1e8 and 1e-6 <= rel_roughness <= 1e-2):
        raise ValueError(f"Swamee-Jain out of range: Re={re:.3g}, eps/D={rel_roughness:.3g}")
    return 0.25 / math.log10(rel_roughness / 3.7 + 5.74 / re**0.9) ** 2


def darcy_head_loss_m(f: float, length_m: float, diameter_m: float, velocity_m_s: float) -> float:
    """Darcy-Weisbach: h_f = f (L/D) v^2 / (2g)."""
    return f * length_m / diameter_m * velocity_m_s**2 / (2 * G)
