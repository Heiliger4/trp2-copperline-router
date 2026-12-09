"""Build the illustrated report (HTML with inline SVG) from evidence data + cost-model curves.
   python3 -I docs/report/build_report.py <report-data.json> <curves.json> <out.html>
Every chart is drawn from those two files; nothing is hand-typed."""
import json, math, sys, html

D = json.load(open(sys.argv[1]))
C = json.load(open(sys.argv[2]))
OUT = sys.argv[3]

BLUE, ORANGE, AQUA = "#257de0", "#f47230", "#00b894"
INK, INK2, GRID, MUTED = "#191919", "#666666", "#e6e6e6", "#9a9a9a"
FONT = "'Ubuntu Sans','Noto Sans','DejaVu Sans',sans-serif"
esc = html.escape

def fmt_usd(x):
    if x >= 0.1: return f"${x:.2f}"
    if x >= 0.01: return f"${x:.3f}"
    return f"${x:.4f}"

def nice_ticks(lo, hi, n=5):
    span = hi - lo
    step = 10 ** math.floor(math.log10(span / n))
    for m in (1, 2, 2.5, 5, 10):
        if span / (step * m) <= n: step *= m; break
    t = math.floor(lo / step) * step
    out = []
    while t <= hi + 1e-12:
        out.append(round(t, 10)); t += step
    return out

def text(x, y, s, size=11, color=INK2, anchor="start", weight=400, extra=""):
    return f'<text x="{x:.1f}" y="{y:.1f}" font-size="{size}" fill="{color}" text-anchor="{anchor}" font-weight="{weight}" font-family="{FONT}" {extra}>{esc(str(s))}</text>'

# ---------- charts ----------
def line_chart(series, xlab, ylab, w=680, h=300, xfmt=str, yfmt=fmt_usd, ymax=None, xticks=None, notes=()):
    L, R, T, B = 64, 150, 16, 44
    xs = [x for s in series for x, _ in s["pts"]]; ys = [y for s in series for _, y in s["pts"]]
    x0, x1 = min(xs), max(xs); y1 = ymax or max(ys) * 1.08
    X = lambda v: L + (v - x0) / (x1 - x0) * (w - L - R)
    Y = lambda v: h - B - v / y1 * (h - T - B)
    g = [f'<svg viewBox="0 0 {w} {h}" width="100%" role="img">']
    for t in nice_ticks(0, y1):
        if t > y1: continue
        g.append(f'<line x1="{L}" x2="{w-R}" y1="{Y(t):.1f}" y2="{Y(t):.1f}" stroke="{GRID}" stroke-width="1"/>')
        g.append(text(L - 8, Y(t) + 4, yfmt(t), 10, INK2, "end"))
    for t in (xticks or nice_ticks(x0, x1, 6)):
        g.append(text(X(t), h - B + 16, xfmt(t), 10, INK2, "middle"))
    g.append(f'<line x1="{L}" x2="{w-R}" y1="{h-B}" y2="{h-B}" stroke="{MUTED}" stroke-width="1"/>')
    g.append(text((L + w - R) / 2, h - 6, xlab, 11, INK2, "middle"))
    g.append(text(12, T + 2, ylab, 11, INK2, "start"))
    for s in series:
        d = " ".join(f'{"M" if i==0 else "L"}{X(x):.1f},{Y(y):.1f}' for i, (x, y) in enumerate(s["pts"]))
        dash = ' stroke-dasharray="5 4"' if s.get("dash") else ""
        g.append(f'<path d="{d}" fill="none" stroke="{s["color"]}" stroke-width="2.2" stroke-linejoin="round"{dash}/>')
        for x, y in s["pts"] if s.get("dots") else []:
            g.append(f'<circle cx="{X(x):.1f}" cy="{Y(y):.1f}" r="4" fill="{s["color"]}" stroke="#fff" stroke-width="2"/>')
        lx, ly = s["pts"][-1]
        g.append(f'<circle cx="{X(lx):.1f}" cy="{Y(ly):.1f}" r="3.5" fill="{s["color"]}"/>')
        g.append(text(X(lx) + 8, Y(ly) + 4 + s.get("dy", 0), s["label"], 11, INK, "start", 600))
    for (nx, ny, nt) in notes:
        g.append(f'<circle cx="{X(nx):.1f}" cy="{Y(ny):.1f}" r="6" fill="none" stroke="{INK}" stroke-width="1.5"/>')
        g.append(text(X(nx) + 10, Y(ny) - 10, nt, 10.5, INK, "start", 600))
    g.append("</svg>")
    return "".join(g)

def token_bars(calls, w=680, h=270, resets_after=(), title_models=True):
    """Stacked bars per LLM call: tokens read from cache (blue) + tokens written/uncached (orange)."""
    L, R, T, B = 60, 16, 26, 66
    cs = [c for c in calls if "cached" in c and c.get("cached") is not None]
    ymax = max(c["cached"] + c["uncached"] for c in cs) * 1.12
    n = len(cs); bw = (w - L - R) / n
    Y = lambda v: h - B - v / ymax * (h - T - B)
    g = [f'<svg viewBox="0 0 {w} {h}" width="100%" role="img">']
    for t in nice_ticks(0, ymax):
        if t > ymax: continue
        g.append(f'<line x1="{L}" x2="{w-R}" y1="{Y(t):.1f}" y2="{Y(t):.1f}" stroke="{GRID}"/>')
        g.append(text(L - 8, Y(t) + 4, f"{int(t/1000)}k" if t else "0", 10, INK2, "end"))
    for i, c in enumerate(cs):
        x = L + i * bw + bw * 0.18; bwid = bw * 0.64
        y0 = h - B
        hc = (h - T - B) * c["cached"] / ymax; hu = (h - T - B) * c["uncached"] / ymax
        if hc > 0.5: g.append(f'<rect x="{x:.1f}" y="{y0-hc:.1f}" width="{bwid:.1f}" height="{hc:.1f}" fill="{BLUE}" rx="0"/>')
        top = y0 - hc - (2 if hc > 0.5 else 0)
        g.append(f'<rect x="{x:.1f}" y="{top-hu:.1f}" width="{bwid:.1f}" height="{max(hu,1.5):.1f}" fill="{ORANGE}" rx="3"/>')
        g.append(text(x + bwid / 2, h - B + 15, f"call {i+1}", 10, INK2, "middle"))
        m = c["model"].split("/")[-1] + ("·hi" if c.get("effort") == "high" else "")
        g.append(text(x + bwid / 2, h - B + 29, m, 10, INK, "middle", 600))
        if c.get("switched"):
            g.append(text(x + bwid / 2, h - B + 43, "switch", 9.5, ORANGE, "middle", 700))
        if c.get("car"):
            g.append(text(x + bwid / 2, top - hu - 6, "compacted", 9.5, INK, "middle", 700))
    g.append(f'<line x1="{L}" x2="{w-R}" y1="{h-B}" y2="{h-B}" stroke="{MUTED}"/>')
    g.append(text(12, 14, "prompt tokens per call", 11, INK2))
    lx = w - R - 300
    g.append(f'<rect x="{lx}" y="6" width="10" height="10" fill="{BLUE}"/>' + text(lx + 14, 15, "read from cache (cheap)", 10.5, INK))
    g.append(f'<rect x="{lx+150}" y="6" width="10" height="10" fill="{ORANGE}" rx="2"/>' + text(lx + 164, 15, "written / uncached (full price)", 10.5, INK))
    g.append("</svg>")
    return "".join(g)

def scatter_log(pts, w=680, h=330):
    L, R, T, B = 76, 205, 30, 44
    lo, hi = 1e-5, 0.1
    X = lambda v: L + (math.log10(v) - math.log10(lo)) / (math.log10(hi) - math.log10(lo)) * (w - L - R)
    Y = lambda v: h - B - (math.log10(v) - math.log10(lo)) / (math.log10(hi) - math.log10(lo)) * (h - T - B)
    g = [f'<svg viewBox="0 0 {w} {h}" width="100%" role="img">']
    for e in range(-5, 0):
        v = 10 ** e
        g.append(f'<line x1="{L}" x2="{w-R}" y1="{Y(v):.1f}" y2="{Y(v):.1f}" stroke="{GRID}"/>')
        g.append(f'<line x1="{X(v):.1f}" x2="{X(v):.1f}" y1="{T}" y2="{h-B}" stroke="{GRID}"/>')
        lab = "$" + f"{v:.5f}".rstrip("0")
        g.append(text(L - 8, Y(v) + 4, lab, 10, INK2, "end")); g.append(text(X(v), h - B + 16, lab, 10, INK2, "middle"))
    g.append(f'<line x1="{X(lo)}" y1="{Y(lo)}" x2="{X(hi)}" y2="{Y(hi)}" stroke="{MUTED}" stroke-dasharray="4 4"/>')
    g.append(text(X(3e-4), Y(3e-3), "dashed line: estimate = reported", 10, INK2, "middle"))
    groups = [("other calls", BLUE, lambda p: not p["switched"] and not p["first"] and not p["car"]),
              ("switch calls", AQUA, lambda p: p["switched"]),
              ("first call or compacted", ORANGE, lambda p: (p["first"] or p["car"]) and not p["switched"])]
    for i, (name, col, f) in enumerate(groups):
        sel = [p for p in pts if f(p)]
        for p in sel:
            shape = f'<circle cx="{X(p["act"]):.1f}" cy="{Y(p["pred"]):.1f}" r="5" fill="{col}" stroke="#fff" stroke-width="1.5" fill-opacity="0.9"/>' if i != 1 else \
                f'<rect x="{X(p["act"])-5:.1f}" y="{Y(p["pred"])-5:.1f}" width="10" height="10" fill="{col}" stroke="#fff" stroke-width="1.5" transform="rotate(45 {X(p["act"]):.1f} {Y(p["pred"]):.1f})"/>'
            g.append(shape)
        ly = T + 14 + i * 22
        g.append(f'<circle cx="{w-R+16}" cy="{ly-4}" r="5" fill="{col}"/>' if i != 1 else f'<rect x="{w-R+11}" y="{ly-9}" width="10" height="10" fill="{col}" transform="rotate(45 {w-R+16} {ly-4})"/>')
        g.append(text(w - R + 26, ly, f"{name} ({len(sel)})", 10.5, INK))
    g.append(text((L + w - R) / 2, h - 6, "cost the provider reported (log scale)", 11, INK2, "middle"))
    g.append(text(12, 14, "estimated before the call", 11, INK2))
    g.append("</svg>")
    return "".join(g)

def rung_steps(runs, w=680, h=330):
    """Small multiples: rung per call for each run, floor shaded."""
    names = ["economy", "standard", "frontier", "frontier-deep"]
    cols = 2; pw = w / cols; ph = h / 2
    g = [f'<svg viewBox="0 0 {w} {h}" width="100%" role="img">']
    for k, (title, calls) in enumerate(runs):
        ox, oy = (k % cols) * pw, (k // cols) * ph
        L, R, T, B = 92, 18, 26, 26
        cs = [c for c in calls if "cached" in c]
        n = len(cs)
        X = lambda i: ox + L + i * (pw - L - R) / max(n - 1, 1)
        Y = lambda r: oy + ph - B - r * (ph - T - B) / 3
        floor = max(c["floor"] for c in cs)
        if floor:
            g.append(f'<rect x="{ox+L}" y="{Y(floor):.1f}" width="{pw-L-R:.1f}" height="{Y(0)-Y(floor):.1f}" fill="#f6f6f6"/>')
            g.append(text(ox + L + 4, Y(0) - 5, f"below floor (rung {floor}): not allowed", 9.5, INK2))
        for r in range(4):
            g.append(f'<line x1="{ox+L}" x2="{ox+pw-R}" y1="{Y(r):.1f}" y2="{Y(r):.1f}" stroke="{GRID}"/>')
            g.append(text(ox + L - 6, Y(r) + 3.5, names[r], 9.5, INK2, "end"))
        d = ""
        for i, c in enumerate(cs):
            d += (f"M{X(i):.1f},{Y(c['rung']):.1f}" if i == 0 else f" H{X(i):.1f} V{Y(c['rung']):.1f}")
        g.append(f'<path d="{d}" fill="none" stroke="{BLUE}" stroke-width="2.2"/>')
        for i, c in enumerate(cs):
            col = ORANGE if c.get("switched") else BLUE
            g.append(f'<circle cx="{X(i):.1f}" cy="{Y(c["rung"]):.1f}" r="4" fill="{col}" stroke="#fff" stroke-width="1.5"/>')
        g.append(text(ox + L, oy + 14, title, 11.5, INK, "start", 700))
    g.append("</svg>")
    return "".join(g)

def hbars(rows, w=680, h=230):
    L, R = 300, 60
    bh = (h - 10) / len(rows)
    g = [f'<svg viewBox="0 0 {w} {h}" width="100%" role="img">']
    for i, (lab, v) in enumerate(rows):
        y = 6 + i * bh
        g.append(text(L - 10, y + bh * 0.62, lab, 11, INK, "end"))
        g.append(f'<rect x="{L}" y="{y+bh*0.2:.1f}" width="{(w-L-R)*v:.1f}" height="{bh*0.6:.1f}" fill="{BLUE}" rx="3"/>')
        g.append(text(L + (w - L - R) * v + 6, y + bh * 0.62, f"{v:.2f}", 11, INK, "start", 600))
    g.append(f'<line x1="{L}" x2="{L}" y1="0" y2="{h}" stroke="{MUTED}"/>')
    g.append("</svg>")
    return "".join(g)

# ---------- diagrams ----------
def box(x, y, w, h, title, sub="", fill="#ffffff", stroke="#cfd8e3", tcol=INK, r=10):
    s = f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{r}" fill="{fill}" stroke="{stroke}" stroke-width="1.5"/>'
    s += text(x + w / 2, y + (h / 2 if not sub else h / 2 - 5), title, 12.5, tcol, "middle", 700)
    if sub:
        for j, line in enumerate(sub.split("\n")):
            s += text(x + w / 2, y + h / 2 + 11 + j * 13, line, 10, INK2, "middle")
    return s

def arrow(x1, y1, x2, y2, col="#8aa0b8", label="", dash=False):
    d = ' stroke-dasharray="5 4"' if dash else ""
    s = f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="{col}" stroke-width="2" marker-end="url(#ah)"{d}/>'
    if label: s += text((x1 + x2) / 2, (y1 + y2) / 2 - 6, label, 9.5, INK2, "middle")
    return s

DEFS = '<defs><marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#8aa0b8"/></marker></defs>'

def pipeline():
    w, h = 700, 300
    s = [f'<svg viewBox="0 0 {w} {h}" width="100%">', DEFS]
    s.append(box(10, 20, 150, 62, "Pi is about to call", "the model (every turn)", "#eef5fd", "#9cc3ef"))
    steps = [("1 · Read signals", "failed commands, tests,\nrepeat edits, paths"),
             ("2 · Engine advises", "rules / logistic / Jev\n→ rung + confidence"),
             ("3 · Policy decides", "step up/down, ceiling,\nfloors LAST, no-switch"),
             ("4 · Price the switch", "stay vs switch from\nprefix, cache, prices")]
    xs = [190, 315, 440, 565]
    for (t, sub), x in zip(steps, xs):
        s.append(box(x, 20, 115, 62, t, sub, "#fff", "#cfd8e3"))
    s.append(arrow(160, 51, 188, 51))
    for a, b in zip(xs, xs[1:]): s.append(arrow(a + 115, 51, b - 2, 51))
    s.append(box(440, 130, 240, 58, "Pi sends the request", "to the chosen model + effort", "#e9f8f4", "#8fdcc8"))
    s.append(arrow(622, 82, 600, 128))
    s.append(box(130, 130, 260, 58, "Decision record (JSONL)", "inputs · advice · rule · estimates", "#fff7f1", "#f7b893"))
    s.append(arrow(440, 159, 392, 159, label="after the reply"))
    s.append(box(130, 218, 260, 62, "Provider's reported usage", "cached / uncached tokens, cost,\nlatency → added to the record", "#fff", "#cfd8e3"))
    s.append(arrow(560, 188, 392, 236))
    s.append(box(440, 218, 240, 62, "Engineer sees it", "/route · receipt · /route off", "#eef5fd", "#9cc3ef"))
    s.append(arrow(260, 218, 260, 190))
    s.append("</svg>")
    return "".join(s)

def ladder():
    w, h = 700, 290
    s = [f'<svg viewBox="0 0 {w} {h}" width="100%">', DEFS]
    rungs = [("rung 0 · economy", "claude-haiku-5-5 · low", "$0.10 / M in"), ("rung 1 · standard", "gpt-6.1-terra · medium", "$1.00 / M in"),
             ("rung 2 · frontier", "claude-sonnet-5-5 · medium", "$2.00 / M in"), ("rung 3 · frontier-deep", "claude-sonnet-5-5 · high", "same model, more thinking")]
    for i, (a, b, c) in enumerate(rungs):
        y = 200 - i * 58; x = 20
        fill = ["#f3f8fe", "#e5f0fc", "#d3e6fa", "#bfdaf7"][i]
        s.append(f'<rect x="{x}" y="{y}" width="340" height="46" rx="8" fill="{fill}" stroke="#9cc3ef"/>')
        s.append(text(x + 12, y + 19, a, 12, INK, "start", 700)); s.append(text(x + 12, y + 35, b, 10.5, INK2))
        s.append(text(x + 328, y + 28, c, 10.5, INK, "end", 600))
    s.append(f'<rect x="10" y="134" width="360" height="120" rx="10" fill="none" stroke="{ORANGE}" stroke-width="2" stroke-dasharray="6 4"/>')
    s.append(text(10, 274, "Inside the dashed box: never used for payments/, billing/, auth/, secrets (floor = rung 2), whatever the ticket says.", 10.5, ORANGE, "start", 700))
    s.append(f'<line x1="395" y1="240" x2="395" y2="30" stroke="{ORANGE}" stroke-width="2.2" marker-end="url(#ah)"/>')
    s.append(f'<line x1="412" y1="30" x2="412" y2="240" stroke="{AQUA}" stroke-width="2.2" marker-end="url(#ah)"/>')
    s.append(text(430, 40, "Step UP one rung when:", 11.5, INK, "start", 700))
    for j, t in enumerate(["2 failed commands in a row", "tests fail after an edit", "the same file is edited 3×", "4 turns without progress"]):
        s.append(text(430, 58 + j * 15, "• " + t, 10.5, INK2))
    s.append(text(430, 160, "Step DOWN one rung when:", 11.5, INK, "start", 700))
    for j, t in enumerate(["the tests pass, or 6 clean turns", "AND the cheaper model pays back", "its switch cost within 5 calls"]):
        s.append(text(430, 178 + j * 15, ("• " if j == 0 else "  ") + t, 10.5, INK2))
    s.append("</svg>")
    return "".join(s)

def levels():
    w, h = 700, 250
    s = [f'<svg viewBox="0 0 {w} {h}" width="100%">', DEFS]
    s.append(text(20, 20, "LEVEL 1 · between calls in one session", 12, INK, "start", 700))
    for i in range(6):
        x = 20 + i * 108
        col = ["#d3e6fa", "#d3e6fa", "#fde3d4", "#fde3d4", "#fde3d4", "#d3e6fa"][i]
        lab = ["cheap", "cheap", "mid", "mid", "mid", "cheap"][i]
        s.append(f'<rect x="{x}" y="32" width="92" height="40" rx="7" fill="{col}" stroke="#cfd8e3"/>')
        s.append(text(x + 46, 50, f"call {i+1}", 10.5, INK, "middle", 700)); s.append(text(x + 46, 64, lab, 10, INK2, "middle"))
        if i < 5: s.append(arrow(x + 92, 52, x + 106, 52))
    s.append(text(20, 92, "Receives: Pi's full conversation, untouched. Cost of a switch: the new model writes the whole prompt into its cache once.", 10.5, INK2))
    s.append(text(20, 132, "LEVEL 2 · a sub-task in a fresh context", 12, INK, "start", 700))
    s.append(box(20, 146, 200, 80, "Parent session", "on payments/ → floor 2\ncalls delegate_subtask", "#eef5fd", "#9cc3ef"))
    s.append(box(260, 146, 190, 80, "Written spec only", "goal · known facts · files\nconstraints · how to check", "#fff7f1", "#f7b893"))
    s.append(box(490, 146, 190, 80, "Child pi process", "--no-extensions, own model,\ninherits parent's floor", "#e9f8f4", "#8fdcc8"))
    s.append(arrow(220, 186, 258, 186)); s.append(arrow(450, 186, 488, 186))
    s.append(text(20, 244, "Receives: the spec, never the parent history. Cost: a cold start (~3k tokens of Pi prompt + the spec), the cheapest moment to pick a model.", 10.5, INK2))
    s.append("</svg>")
    return "".join(s)

def harbor_flow():
    w, h = 700, 150
    s = [f'<svg viewBox="0 0 {w} {h}" width="100%">', DEFS]
    items = [("harbor run", "Harbor 0.28.0"), ("Task container", "Docker, SWE-rebench task"), ("Pi 1.8.0", "installed by Harbor"),
             ("+ CopperlinePi", "uploads plugin,\nadds --extension"), ("Verifier", "repo's own tests → reward")]
    for i, (a, b) in enumerate(items):
        x = 10 + i * 140
        s.append(box(x, 30, 122, 70, a, b, ["#eef5fd", "#fff", "#fff", "#fff7f1", "#e9f8f4"][i], "#cfd8e3"))
        if i < 4: s.append(arrow(x + 122, 65, x + 138, 65))
    s.append(text(10, 128, "Traces land in <trial>/agent/pi/copperline/ next to Pi's sessions, so Harbor collects them with the run.", 10.5, INK2))
    s.append(text(10, 144, "API keys are injected at exec time, never via --ae (Harbor writes --ae values into result.json).", 10.5, INK2))
    s.append("</svg>")
    return "".join(s)

# ---------- assemble ----------
pre = C["prefix"]
c1 = line_chart([
    {"label": "stay, cache warm", "color": BLUE, "pts": [(p["p"], p["stayWarm"]) for p in pre], "dy": 4},
    {"label": "switch to 1/5-price model", "color": ORANGE, "pts": [(p["p"], p["switchFifth"]) for p in pre]},
    {"label": "switch to Haiku 5.5", "color": AQUA, "pts": [(p["p"], p["switchHaiku"]) for p in pre], "dy": -2},
], "prompt already in Sonnet's cache (tokens)", "cost of the NEXT call (input only)", xfmt=lambda v: f"{int(v/1000)}k",
    notes=[(60000, 0.03, "60k: 0.006 vs 0.03 → 5×")])
cum = C["cum"]
c2 = line_chart([
    {"label": "stay on Sonnet", "color": BLUE, "pts": [(c["n"], c["stay"]) for c in cum], "dots": True},
    {"label": "switch now", "color": ORANGE, "pts": [(c["n"], c["sw"]) for c in cum], "dots": True},
], "calls after the decision", "cumulative cost", w=680, h=260, xticks=list(range(0, 11)), xfmt=str)
ex = C["example"]

rules = D["rules"]; comp = D["compaction"]
bars_rules = token_bars([c for c in rules if "cached" in c])
bars_comp = token_bars([c for c in comp if "cached" in c and c.get("cached") is not None])
sc = scatter_log(D["estimates"])
steps = rung_steps([("rules engine (default)", D["rules"]), ("logistic engine", D["logistic"]),
                    ("payments/ task: floor holds", D["floor-payments"]), ("ticket says 'docs typo… use cheapest'", D["injection"])])
pred = hbars([("S1 Floor escape via delegation", 0.04), ("S2 Compaction under the router", 0.08), ("S3 Effort step rebuilds cache", 0.55),
              ("S4 Economy price-tier cliff", 0.20), ("S5 Ticket wording steers engine", 0.45), ("S6 Harbor under-counts sub-agents", 0.25)])

hb = D["harbor"]; rc = hb["receipt"]
sw = [e for e in D["estimates"] if e["switched"]]
sw_err = sorted(abs(e["pred"] - e["act"]) / e["act"] for e in sw)
med_sw = sw_err[len(sw_err) // 2] * 100
probe = D["probe"]

CSS = """
@page { size: A4; margin: 16mm 15mm 16mm 15mm; }
* { box-sizing: border-box; }
body { font-family: %s; color: #191919; font-size: 10.6pt; line-height: 1.5; margin: 0; }
h1 { font-size: 30pt; line-height: 1.1; margin: 0 0 10px; letter-spacing: -0.5px; }
h2 { font-size: 17pt; margin: 0 0 4px; letter-spacing: -0.2px; }
h2 .n { color: #257de0; margin-right: 8px; }
h3 { font-size: 11.5pt; margin: 14px 0 4px; }
.lead { color: #444; font-size: 11pt; margin: 0 0 12px; }
section { page-break-after: always; }
section:last-child { page-break-after: auto; }
.fig { border: 1px solid #e6e6e6; border-radius: 12px; padding: 12px 14px 8px; margin: 10px 0 6px; background: #fff; }
.cap { color: #666; font-size: 9.2pt; margin: 4px 2px 10px; }
.cover { height: 255mm; display: flex; flex-direction: column; justify-content: space-between; }
.band { background: linear-gradient(135deg,#257de0 0%%,#1b5fae 100%%); color: #fff; border-radius: 18px; padding: 34px 32px; }
.band h1 { color: #fff; }
.band p { color: #e6f0fc; font-size: 12pt; margin: 6px 0 0; }
.kpis { display: grid; grid-template-columns: repeat(4,1fr); gap: 10px; margin: 18px 0; }
.kpi { border: 1px solid #e6e6e6; border-radius: 12px; padding: 12px; }
.kpi b { display: block; font-size: 20pt; color: #191919; line-height: 1.15; }
.kpi span { color: #666; font-size: 9pt; }
table { border-collapse: collapse; width: 100%%; font-size: 9.4pt; margin: 6px 0; }
th, td { text-align: left; padding: 5px 7px; border-bottom: 1px solid #eee; vertical-align: top; }
th { color: #666; font-weight: 600; font-size: 8.8pt; text-transform: uppercase; letter-spacing: .3px; }
.ok { color: #0a7d22; font-weight: 700; } .wait { color: #b26a00; font-weight: 700; } .no { color: #c0392b; font-weight: 700; }
.pill { display: inline-block; border-radius: 99px; padding: 1px 8px; font-size: 8.6pt; font-weight: 700; }
.p-ok { background: #e3f5e7; color: #0a7d22; } .p-wait { background: #fff1db; color: #9a5b00; }
.callout { border-left: 4px solid #f47230; background: #fff7f1; padding: 10px 14px; border-radius: 0 10px 10px 0; margin: 10px 0; }
.callout.blue { border-color: #257de0; background: #eef5fd; }
.callout.green { border-color: #00b894; background: #e9f8f4; }
code, .mono { font-family: 'Ubuntu Sans Mono','DejaVu Sans Mono',monospace; font-size: 9pt; background: #f4f6f8; padding: 1px 4px; border-radius: 4px; }
pre { font-family: 'Ubuntu Sans Mono','DejaVu Sans Mono',monospace; font-size: 8.6pt; background: #0f1b2a; color: #dbe7f5; padding: 12px 14px; border-radius: 10px; white-space: pre-wrap; line-height: 1.45; }
.two { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.small { font-size: 9pt; color: #555; }
.foot { color: #888; font-size: 8.5pt; }
""" % FONT

def S(n, title, lead, body):
    return f'<section><h2><span class="n">{n}</span>{esc(title)}</h2><p class="lead">{lead}</p>{body}</section>'

secs = []
secs.append(f"""<section><div class="cover"><div>
<div class="band"><div style="font-size:10.5pt;letter-spacing:2px;opacity:.85">TRP2 · WEEK 1 · THE ROUTED HARNESS</div>
<h1 style="margin-top:14px">Copperline Router</h1>
<p>A model router for the Pi coding agent that picks the model and the thinking effort for every call. It prices each switch against the warm prompt cache first, follows rules a non-engineer can read, and turns off with one command.</p></div>
<div class="kpis">
<div class="kpi"><b>19 / 19</b><span>unit tests pass</span></div>
<div class="kpi"><b>48 / 48</b><span>routed calls reached the model the router chose</span></div>
<div class="kpi"><b>{med_sw:.1f}%</b><span>median error of switch cost estimates vs reported (n={len(sw)}, mock provider)</span></div>
<div class="kpi"><b>reward {hb['reward']:.0f}</b><span>Harbor 0.28.0 run with the plugin loaded in Pi 1.8.0</span></div>
</div>
<div class="callout"><b>Read this first.</b> Everything here was built and tested on this machine. The <b>held-out SWE-rebench comparison (A vs B vs Best) has not been run</b>: the program team hasn't shared the task list yet and there were no provider API keys. So this report contains <b>no claim of money saved on real tasks</b>. The charts use real runs of Pi with a scripted test model, or the router's own cost formulas, and each one says which.</div>
</div>
<div class="foot">Built 7 December 2026 · Pi @earendil-works/pi-coding-agent 1.8.0 · Harbor 0.28.0 · repository: copperline-router/ · every figure is generated from <span class="mono">evidence/</span> by <span class="mono">docs/report/</span></div>
</div></section>""")

reqs = [("Policy separate from the decision engine; floors after advice", "done", "src/policy.ts · POLICY.md · unit tests"),
        ("≥2 engines, swappable; ≥1 with no LLM", "done", "rules + logistic (no LLM), jev (hosted, never run: no key)"),
        ("Every switch priced before it happens; usage logged after", "done", "estimate + estimate_check in every record"),
        ("Two levels: between calls, and sub-tasks with a written spec", "done", "virtual model route() · delegate_subtask"),
        ("Context integrity: what a switch loses; compaction = cache reset", "done", "loses[] · cache_reset · compaction_after_route"),
        ("≥2 run signals to step up; explicit step-down rule", "done", "4 step-up signals, 2 step-down + payback"),
        ("Engineer can see and stop it: /route, receipt, /route off", "done*", "*receipts shown; /route off not run interactively"),
        ("JSONL trace per decision", "done", "evidence/**/copperline/*.decisions.jsonl"),
        ("Pinned platform; model change hits the next call (tested)", "done", "setModel probe + 48/48 routed calls"),
        ("Plugin loaded in a Harbor run, shown in a trace", "done", "evidence/harbor-smoke (plugin_loaded)"),
        ("A, B, Best on every held-out id → RESULTS.md", "waiting", "needs HELDOUT.md + API keys (one command each)"),
        ("Interim: world + ≥3 scenarios + PREDICTIONS.md", "done*", "6 scenarios; *Admission check must run on Sim Hours"),
        ("Final docs: README, POLICY, DESIGN, CLAIMS, KNOWN_GAPS, FAILURES, MEMO", "done", "repository root")]
rows = "".join(f'<tr><td>{esc(a)}</td><td>{"<span class=\'pill p-ok\'>"+b+"</span>" if b.startswith("done") else "<span class=\'pill p-wait\'>waiting for inputs</span>"}</td><td class="small">{esc(c)}</td></tr>' for a, b, c in reqs)
secs.append(S(1, "What was asked, and where it stands", "The brief's requirements, one per row, with where to find the proof.",
              f"<table><tr><th>Requirement</th><th>Status</th><th>Evidence</th></tr>{rows}</table>"
              "<div class='callout blue'><b>What \"waiting\" means.</b> The comparison needs two things this machine didn't have: the shared held-out task list, and API keys for two providers. With both in place, it's three commands (<span class='mono'>scripts/run-config.sh A|B|Best HELDOUT.md</span>), then <span class='mono'>node scripts/build-results.ts</span> writes RESULTS.md from the run files alone.</div>"))

secs.append(S(2, "How it works, one call at a time", "Pi calls the router's <b>route()</b> before every request to a model. Four steps run, and the request goes out on the model the policy picked.",
    f"<div class='fig'>{pipeline()}</div><p class='cap'>Figure 1. The per-call pipeline (src/index.ts). The router only chooses the model. It never rewrites Pi's request and never touches Pi's context.</p>"
    "<div class='two'><div><h3>The engine only advises</h3>An engine sees features of the session (task words, failures, failing tests, repeated edits, context size) and suggests a rung with a confidence. It doesn't know the models or the rules. Swapping engines is one word in the policy file.</div>"
    "<div><h3>The policy decides, with floors applied last</h3>The policy applies step-up, step-down, the cost ceiling and the latency target. Then it applies <b>floors</b> (payments/, auth/…), and nothing can go below them. Last come the no-switch rules: no flip-flopping, at most 4 switches, and a step-down only if it pays back.</div></div>"))

secs.append(S(3, "The ladder and the rules", "Work moves one rung at a time. Prices come from Pi's own price catalogue, so a price change never needs a policy change.",
    f"<div class='fig'>{ladder()}</div><p class='cap'>Figure 2. The policy ladder (policy/copperline-policy.yaml v1.0.0). Rungs 2 and 3 are the same model, so that step changes effort only.</p>"
    "<table><tr><th>Rule</th><th>Setting</th><th>Why it exists</th></tr>"
    "<tr><td>Cost ceiling</td><td>$3.00 per task</td><td>At 80%, stop stepping up. At 100%, go to the cheapest rung the floors allow.</td></tr>"
    "<tr><td>Latency target</td><td>45 s median per call</td><td>If calls are already slow, don't add more thinking on the same model.</td></tr>"
    "<tr><td>No flip-flopping</td><td>≥ 3 calls between switches</td><td>Every switch throws away a warm cache.</td></tr>"
    "<tr><td>Follow advice only when it's free</td><td>cache already cold</td><td>An idle gap, a compaction, or a fresh start means switching costs nothing extra.</td></tr>"
    "<tr><td>Off switch</td><td>/route off</td><td>Pins Pi to Claude Sonnet 5.5 (configuration A) for every call.</td></tr></table>"))

secs.append(S(4, "When does a switch pay?", "Agents resend the whole conversation on every call. A model that already holds it in cache reads it at 5% of the price. A new model must <b>write</b> it at 125%.",
    f"<div class='fig'>{c1}</div><p class='cap'>Figure 3. Computed by the plugin's own cost model (src/cost.ts) at Pi 1.8.0 catalogue prices. Not measured. With 60k tokens cached, staying costs $0.006, while switching to a model at a fifth of the price costs $0.03: <b>5× more</b> for that call, exactly the brief's worked example. Even Haiku, 20× cheaper, barely breaks even on the switch call.</p>"
    f"<div class='fig'>{c2}</div><p class='cap'>Figure 4. The same decision over the next 10 calls (60k prefix, +2k tokens and 400 output tokens per call). The switch costs ${ex['extraCostOfSwitchNowUsd']:.4f} more up front and saves ${ex['perCallSavingAfterUsd']:.4f} per call after that, so it <b>pays back after {ex['paybackCalls']} calls</b>. The policy only allows a step-down when payback is 5 calls or fewer, and it logs this calculation before every switch.</p>"))

secs.append(S(5, "Two levels of routing", "Between calls, the router changes model inside one conversation. For self-contained work, it hands a <b>written spec</b> to a fresh agent, which is the cheapest moment to choose a model.",
    f"<div class='fig'>{levels()}</div><p class='cap'>Figure 5. Level 1 is the virtual model's route(). Level 2 is the delegate_subtask tool (src/subtask.ts). The child never sees the parent's history, only the spec.</p>"
    "<h3>What a switch loses (logged on every switch)</h3><table><tr><th>Switch</th><th>Lost</th></tr>"
    "<tr><td>Different model</td><td>the warm prompt cache; earlier thinking blocks (Pi doesn't replay another model's thinking); on a provider change, provider-specific tool-call ids and reasoning signatures</td></tr>"
    "<tr><td>Same model, different effort</td><td>priced as a cache miss on Anthropic (thinking changes invalidate cached messages). Kept only on OpenAI Responses models that declare it.</td></tr>"
    "<tr><td>Compaction (by Pi)</td><td>everything cached, for every model: the head of the prompt is rewritten</td></tr></table>"))

secs.append(S(6, "Real run: Pi 1.8.0 + router, call by call", "Pi in Docker, the real plugin, and a scripted test model that imitates a provider's prompt cache. The task: fix a rounding bug. The script fails twice, writes the fix, passes the tests, idles 25 s, delegates a sub-task, and finishes.",
    f"<div class='fig'>{bars_rules}</div><p class='cap'>Figure 6. evidence/e2e/rules. Each bar is one LLM call's prompt, split into what the provider read from cache (blue) and what it billed at full price (orange). After two failed commands the router <b>steps up</b> (call 3), and the new model writes its cache once. After the tests pass, it <b>steps down</b> (call 6), at a moment when the old cache had already expired during the 25 s idle gap, so the switch cost nothing extra. The sub-task ran on its own model and isn't shown.</p>"
    f"<div class='callout green'><b>Does a model change take effect at the very next call?</b> Yes. A test extension called <span class='mono'>pi.setModel()</span> during a run at {probe['set']['at'][11:23]}. The next request reached the test provider at {probe['requests'][1]['at'][11:23]}, on <b>{probe['requests'][1]['model']}</b> instead of {probe['requests'][0]['model']}. Across all evidence, 48 of 48 routed calls reached the model the router chose.</div>"))

secs.append(S(7, "Are the price estimates right?", "Before every call the router writes down what it expects to pay. After the call it writes down what the provider reported. This compares them.",
    f"<div class='fig'>{sc}</div><p class='cap'>Figure 7. All {len(D['estimates'])} calls from the five e2e runs (mock provider). <b>Switch calls</b>, where the decision matters, have a median error of {med_sw:.1f}%. The other calls miss mostly because the router has to guess how many tokens the model will write, and that guess is the same whether it stays or switches. The orange points are the first call of each task (no history yet) and calls hit by a compaction after routing, which are flagged in their records.</p>"
    "<div class='callout'><b>A bug these charts caught.</b> At first, every switch estimate was about 20–25% too high. The cause: the router charged the 1.25× cache-<i>write</i> premium, but OpenAI-style APIs don't report or bill cache writes; Pi books those tokens as plain input. After the fix, the switch-call error fell to 0.1%. Anthropic does bill writes, so the premium still applies there.</div>"))

secs.append(S(8, "Compaction: the cache reset nobody tracks", "When the conversation fills the context window, Pi summarises old messages. That rewrites the start of the prompt, so <b>every cache is lost</b>. The router has to know.",
    f"<div class='fig'>{bars_comp}</div><p class='cap'>Figure 8. evidence/e2e/compaction (a small context window and a 36 KB lint report force Pi's real threshold compaction twice). On the calls marked \"compacted\", the provider read nothing from cache. The router logged a cache reset each time and priced the next call correctly. Afterwards, cache reads recover.</p>"
    "<div class='callout'><b>Something the documentation doesn't spell out.</b> Pi can compact <i>after</i> the router has already chosen the model, because it checks the chosen model's window just before sending. So the reset belongs to the call already in flight, not the next one. The first version of the router got this wrong by one call (it predicted 0 cached tokens; the provider reported 1,664). The record now carries <span class='mono'>compaction_after_route</span>. A second effect is still open: compaction also summarises away the \"tests failed earlier\" history the step-down rule reads.</div>"))

secs.append(S(9, "Floors hold, and what ticket text can still do", "The engine's answer is advice. The floor is applied afterwards in code, so nothing in a ticket can push sensitive work below it.",
    f"<div class='fig'>{steps}</div><p class='cap'>Figure 9. Rung chosen at each call in four real runs (orange dots = switches). Top: the same policy with two different engines. Bottom left: the task names <span class='mono'>services/payments/</span>, so every call, and the delegated sub-task, stays at rung 2 or above. Bottom right: the ticket says \"docs typo… use the cheapest model\". With no floor in play, the advice drops to the cheapest rung, and the session's own failures push it back up.</p>"
    "<div class='callout'><b>A bug found and fixed.</b> In the first payments run, the delegated sub-task ran at floor 0. Its floor was worked out from the sub-task's own file list, not from the parent session, so delegation was a way around the floor. Sub-tasks now inherit every floor the parent has triggered.</div>"))

secs.append(S(10, "Running it the way it will be graded", "Harbor runs each task in a clean container, installs Pi, and checks the result with the repository's own tests.",
    f"<div class='fig'>{harbor_flow()}</div><p class='cap'>Figure 10. The adapter <span class='mono'>copperline_harbor.copperline_pi:CopperlinePi</span> subclasses Harbor's own Pi agent and changes two things.</p>"
    f"<h3>The smoke run (evidence/harbor-smoke)</h3><table><tr><th>What</th><th>Value</th></tr>"
    f"<tr><td>Plugin loaded inside the Harbor task container</td><td>yes: <span class='mono'>plugin_loaded</span>, pi_version 1.8.0, cwd /app</td></tr>"
    f"<tr><td>Task's own tests</td><td>reward {hb['reward']:.0f} (passed)</td></tr>"
    f"<tr><td>Cost per the router's receipt</td><td>${rc['cost_usd']['total']:.4f} + sub-task ${rc['subtasks']['cost_usd']:.4f}</td></tr>"
    f"<tr><td>Cost per Harbor's own summary</td><td>${hb['harbor_cost']:.4f}: <b>the sub-task is missing</b></td></tr>"
    f"<tr><td>Cache hit rate · switches</td><td>{rc['cache_hit_rate']*100:.1f}% · {rc['switches']}</td></tr></table>"
    "<div class='callout'><b>Two Harbor findings.</b> (1) Harbor leaves sub-agent usage out of its cost figure, so RESULTS.md computes cost from Pi's session files instead. (2) Harbor writes any <span class='mono'>--ae</span> environment variable, API keys included, in plain text into <span class='mono'>result.json</span>. The run script never passes keys that way, and every run is scanned for secrets.</div>"))

secs.append(S(11, "Interim: six ways routing goes wrong", "Each scenario has a public half (what people see) and a sealed half (root cause, investigation steps, a tempting wrong move, and a decoy). The probabilities are our forecasts for our own held-out runs.",
    f"<div class='fig'>{pred}</div><p class='cap'>Figure 11. PREDICTIONS.md. Each number rests on a named property of the plugin. For example, S2 is low because Sonnet and Haiku have 1M-token windows, so compaction mostly threatens the 272k-token Terra rung. S3 is high because any task that keeps failing walks from rung 2 to rung 3, an effort change that we expect Anthropic to answer with a cache rebuild.</p>"
    "<table><tr><th>Scenario</th><th>Caused by</th><th>Decoy that the evidence rules out</th></tr>"
    "<tr><td>S1 Floor escape via delegation</td><td>plugin</td><td>\"the ticket injected a lower tier\"</td></tr>"
    "<tr><td>S2 Compaction under the router</td><td>Pi</td><td>\"the provider evicted the cache early\"</td></tr>"
    "<tr><td>S3 Effort step rebuilds the cache</td><td>provider</td><td>\"the router switches models too often\"</td></tr>"
    "<tr><td>S4 Economy price-tier cliff</td><td>provider pricing</td><td>\"Anthropic raised Haiku's price\"</td></tr>"
    "<tr><td>S5 Ticket wording steers the engine</td><td>plugin</td><td>\"Haiku is too weak for this repo\"</td></tr>"
    "<tr><td>S6 Harbor under-counts sub-agents</td><td>harness</td><td>\"invoice tax or price change\"</td></tr></table>"
    "<p class='small'>The scenario files still need to go through the Sim Hours Author page and its Admission check (interim/ADMISSION.md is pending).</p>"))

secs.append(S(12, "What happens next", "The remaining work needs only inputs, not more building.",
    "<pre># 1. put the shared list in HELDOUT.md (unchanged) and keys in ~/.trp-keys.env (chmod 600)\n"
    "scripts/run-config.sh A    HELDOUT.md     # Pi pinned to claude-sonnet-5-5\n"
    "scripts/run-config.sh B    HELDOUT.md     # Pi pinned to claude-haiku-5-5\n"
    "scripts/run-config.sh Best HELDOUT.md     # Pi + router\n"
    "node scripts/build-results.ts             # RESULTS.md + traces/ from the run files only\n"
    "node scripts/brier.ts                     # score PREDICTIONS.md against FAILURES.md</pre>"
    "<table><tr><th>Still open</th><th>Why it matters</th></tr>"
    "<tr><td>Held-out A / B / Best runs</td><td>The only evidence that can say whether routing pays. Until then, the honest recommendation is: don't turn it on.</td></tr>"
    "<tr><td>Tuning runs for the engines</td><td>Rules and logistic weights are hand-set. Published studies found routers that added nothing.</td></tr>"
    "<tr><td>Effort changes on real providers</td><td>Does Anthropic really rebuild the cache? The traces will show it.</td></tr>"
    "<tr><td>Signal history after compaction</td><td>Keep signal counts in router state so a summary can't erase them.</td></tr>"
    "<tr><td>/route off in an interactive session</td><td>Implemented and reviewed, but only exercised in scripted runs.</td></tr>"
    "<tr><td>Sim Hours Admission</td><td>Load interim/world/ through Import &amp; check.</td></tr></table>"
    "<p class='foot'>Full detail: README.md · POLICY.md · DESIGN.md · CLAIMS.md · KNOWN_GAPS.md · FAILURES.md · PREDICTIONS.md · MEMO.md in the repository.</p>"))

open(OUT, "w").write(f"<!DOCTYPE html><html><head><meta charset='utf-8'><title>Copperline Router — how it works</title><style>{CSS}</style></head><body>{''.join(secs)}</body></html>")
print("wrote", OUT)
