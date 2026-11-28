"""SymPy checks for paper/02-formulation.qmd."""
import sympy as sp


def prop_1_cycle_telescopes(n: int = 5) -> bool:
    """Summing u_j - u_i around any directed cycle of n nodes gives 0, so the drop terms must sum to <= 0."""
    u = sp.symbols(f"u0:{n}")
    return sp.simplify(sum(u[(i + 1) % n] - u[i] for i in range(n))) == 0


def prop_2_big_m_is_smallest_valid() -> bool:
    """Inactive arc: u_b - u_a + M >= 0 must hold for all 0 <= u_a, u_b <= M. Its minimum over the box is 0,
    so M is valid, and any M' = M - d with d > 0 leaves the corner u_a = M, u_b = 0 violated."""
    ua, ub, M, d = sp.symbols("u_a u_b M d", positive=True)
    worst = (ub - ua + M).subs({ua: M, ub: 0})
    return worst == 0 and sp.simplify((ub - ua + M - d).subs({ua: M, ub: 0})) == -d


def eq_2_9_annuity() -> bool:
    """sum_{t=1}^{N} (1+i)^-t equals (1 - (1+i)^-N) / i."""
    i, t = sp.symbols("i t", positive=True)
    N = sp.Symbol("N", integer=True, positive=True)
    lhs = sp.summation((1 + i) ** -t, (t, 1, N))
    return sp.simplify(lhs - (1 - (1 + i) ** -N) / i) == 0


def tangent_error() -> bool:
    """f^2 - (2 t f - t^2) = (f - t)^2 >= 0, so tangents never over-estimate; between tangents at t and t + D the
    worst gap is at the midpoint, where it equals D^2 / 4."""
    f, t, D = sp.symbols("f t D", positive=True)
    gap = f**2 - (2 * t * f - t**2)
    return sp.expand(gap - (f - t) ** 2) == 0 and sp.simplify(gap.subs(f, t + D / 2) - D**2 / 4) == 0
