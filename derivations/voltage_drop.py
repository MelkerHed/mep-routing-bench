"""Machine checks for paper/01-voltage-drop.qmd. Each function proves one numbered equation with SymPy; tests run them all."""
import sympy as sp

U_r, I, R, X, phi, eps = sp.symbols("U_r I R X varphi epsilon", positive=True)
P = I * (R * sp.cos(phi) + X * sp.sin(phi))  # in-phase part of the drop
Q = I * (X * sp.cos(phi) - R * sp.sin(phi))  # quadrature part


def eq_1_3_phasor_split() -> bool:
    """(1.3): U_s = U_r + I e^{-j phi} (R + jX) has real part U_r + P and imaginary part Q."""
    U_s = sp.expand(U_r + I * (sp.cos(phi) - sp.I * sp.sin(phi)) * (R + sp.I * X))
    return sp.simplify(sp.re(U_s) - (U_r + P)) == 0 and sp.simplify(sp.im(U_s) - Q) == 0


def eq_1_5_series() -> sp.Expr:
    """(1.5): expanding |U_s| - U_r in the current (scaled by epsilon) gives P + Q^2/(2 U_r) + O(epsilon^3)."""
    du = sp.sqrt((U_r + eps * P) ** 2 + (eps * Q) ** 2) - U_r
    return sp.simplify(sp.series(du, eps, 0, 3).removeO().subs(eps, 1))


def eq_1_5_holds() -> bool:
    return sp.simplify(eq_1_5_series() - (P + Q**2 / (2 * U_r))) == 0


def eq_1_2_line_vs_phase_percent() -> bool:
    """(1.2): sqrt(3) u / U equals u / U0 when U = sqrt(3) U0, so the percentage is the same on either basis."""
    u, U0 = sp.symbols("u U_0", positive=True)
    return sp.simplify(sp.sqrt(3) * u / (sp.sqrt(3) * U0) - u / U0) == 0


if __name__ == "__main__":
    print(eq_1_3_phasor_split(), eq_1_5_holds(), eq_1_2_line_vs_phase_percent())
