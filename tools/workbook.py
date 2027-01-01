"""Builds Performance_Test_Scenarios.xlsx from config/*.json and a campaign's results.json.

    python tools/workbook.py results/<campaign>

One worksheet per module (one row per scenario), plus Summary, Tool choice and Environment sheets. The 'Actual
observations' and 'Execution status' columns are copied from results.json, which report.mjs builds from the run files.
"""
import json
import sys
from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

ROOT = Path(__file__).resolve().parent.parent
campaign_dir = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "results" / "2026-12-31_campaign"
campaign_dir = campaign_dir if campaign_dir.is_absolute() else ROOT / campaign_dir
data = json.loads((campaign_dir / "results.json").read_text(encoding="utf-8"))
catalog = json.loads((ROOT / "config" / "modules.json").read_text(encoding="utf-8"))
workloads = json.loads((ROOT / "config" / "workloads.json").read_text(encoding="utf-8"))
env = json.loads((ROOT / "config" / "environments.json").read_text(encoding="utf-8"))["local"]

OUT = ROOT / "Performance_Test_Scenarios.xlsx"
HEAD = PatternFill("solid", fgColor="1F3A5F")
KEY = PatternFill("solid", fgColor="E8EEF6")
GREEN, RED, AMBER = (PatternFill("solid", fgColor=c) for c in ("D9F2E1", "F8D7D4", "FFF0CC"))
thin = Side(style="thin", color="BBBBBB")
BOX = Border(left=thin, right=thin, top=thin, bottom=thin)
WRAP = Alignment(wrap_text=True, vertical="top")


def header(ws, row, titles):
    for c, t in enumerate(titles, start=1):
        cell = ws.cell(row=row, column=c, value=t)
        cell.font, cell.fill, cell.alignment, cell.border = Font(bold=True, color="FFFFFF"), HEAD, WRAP, BOX


def kv(ws, rows, widths=(30, 120)):
    for i, (k, v) in enumerate(rows, start=1):
        a, b = ws.cell(row=i, column=1, value=k), ws.cell(row=i, column=2, value=v)
        a.font, a.fill = Font(bold=True), KEY
        for cell in (a, b):
            cell.alignment, cell.border = WRAP, BOX
    ws.column_dimensions["A"].width, ws.column_dimensions["B"].width = widths


def status_fill(text):
    return GREEN if text.startswith("PASS") else AMBER if text.startswith("OBSERVED") else RED


ENV_TEXT = (
    f"{env['description']}. Backend: Dotstrap API (Node 22, Hono), unmodified, started with the repository's local entrypoint. "
    "Database: Firestore EMULATOR (no cloud database). Auth: real Google-signed tokens, verified for real. "
    "k6, backend and emulator share one 4-core/8-thread, 7.7 GB Windows 11 laptop; localhost network; rate limiter raised for the runs. See sheet 'Environment'."
)
PERF_METRICS = (
    "Response time avg / median / p90 / p95 / p99 / max; throughput (req/s); total, failed and error %; checks passed; "
    "connection time; data sent/received; backend, emulator and load-generator CPU and memory."
)

wb = Workbook()

# ------------------------------------------------------------------ Summary
ws = wb.active
ws.title = "Summary"
ws["A1"] = "Dotstrap API - Performance Test Scenarios and Results"
ws["A1"].font = Font(bold=True, size=14)
ws["A2"] = f"Campaign {data['campaign']} - all figures from the run files in results/{data['campaign']}/"
ws["A2"].font = Font(italic=True)
PROFILES = list(workloads["profiles"].keys())
header(ws, 4, ["Module"] + [workloads["profiles"][p]["type"] for p in PROFILES])
by = {(s["module"], s["profile"]): s for s in data["scenarios"]}
for r, m in enumerate(catalog["modules"].values(), start=5):
    ws.cell(row=r, column=1, value=f"{m['id'].upper()} {m['name']}").font = Font(bold=True)
    for c, p in enumerate(PROFILES, start=2):
        s = by.get((m["id"], p))
        cell = ws.cell(row=r, column=c, value=s["status"] if s else "NOT RUN")
        cell.fill, cell.alignment, cell.border = (status_fill(s["status"]) if s else RED), WRAP, BOX
notes = [
    "PASS = every proposed threshold held in every run. OBSERVED = stress/spike have no latency gate: the run completed within survival limits (error rate < 5 %, checks > 95 %) and its latency and throughput are recorded as findings. FAIL = a proposed threshold was crossed.",
    f"REQUIREMENTS BASIS: {catalog['thresholdBasis']}. No numeric performance requirement has been ratified for Dotstrap (master-backend-architecture.md sections 3 and 57.4). Every latency threshold here is the tester's proposal, not a documented requirement.",
    "Detailed analysis, charts and limitations: Performance_Test_Report.html.",
]
for i, n in enumerate(notes, start=9):
    ws.cell(row=i, column=1, value=n).alignment = WRAP
    ws.merge_cells(start_row=i, start_column=1, end_row=i, end_column=8)
    ws.row_dimensions[i].height = 48
ws.column_dimensions["A"].width = 30
for c in range(2, 9):
    ws.column_dimensions[get_column_letter(c)].width = 28

# ------------------------------------------------------------------ module sheets
COLS = [
    ("Module name", 18), ("Scenario ID", 20), ("Test objective", 48), ("Business workflow", 48), ("Environment configuration", 40),
    ("Test data and parameters", 38), ("Execution steps", 44), ("User load configuration", 40), ("Expected results", 36),
    ("Performance metrics", 36), ("Acceptance criteria", 52), ("Actual observations", 70), ("Execution status", 24),
]
for m in catalog["modules"].values():
    sh = wb.create_sheet(f"{m['id'].upper()} {m['name']}"[:31])
    header(sh, 1, [c for c, _ in COLS])
    for i, (_, w) in enumerate(COLS, start=1):
        sh.column_dimensions[get_column_letter(i)].width = w
    row = 2
    for s in [x for x in data["scenarios"] if x["module"] == m["id"]]:
        strict = workloads["profiles"][s["profile"]]["gate"] == "strict"
        steps = (
            "1. Start emulator + backend: run\\start-environment.ps1\n"
            f"2. run\\perf.ps1 -Module {m['id']} -Profile {s['profile']}\n"
            "   (mints fresh tokens, runs k6, samples resource use)\n"
            f"3. Read results/{data['campaign']}/{m['id']}/{s['profile']}-<n>/ (summary.json, dashboard.html, resources.csv)"
        )
        expected = (
            "Every acceptance criterion holds; every functional check passes (status codes, correct handle/version, no private data, 401/404/409 where required)."
            if strict
            else "Service stays correct and error-free under the load; latency, throughput and the first resource limit are recorded for analysis (no latency gate)."
        )
        values = [
            f"{m['id'].upper()} {m['name']}", s["id"], s["objective"], s["workflow"] + "\nRoutes: " + s["routes"], ENV_TEXT,
            s["data"], steps, s["load"], expected, PERF_METRICS, s["acceptance"], s["observations"], s["status"],
        ]
        for c, v in enumerate(values, start=1):
            cell = sh.cell(row=row, column=c, value=v)
            cell.alignment, cell.border = WRAP, BOX
        sh.cell(row=row, column=13).fill = status_fill(s["status"])
        sh.cell(row=row, column=13).font = Font(bold=True)
        sh.row_dimensions[row].height = 230
        row += 1
    sh.freeze_panes = "C2"

# ------------------------------------------------------------------ tool + environment
kv(wb.create_sheet("Tool choice"), [
    ("Tool chosen", "Grafana k6 (v2.4.0)"),
    ("Why k6", "Workloads, thresholds and checks are code (JavaScript): reviewable in a diff, reusable through modules, and run by one binary with a pass/fail exit code. Stages (ramping VUs) model ramp, spike and soak directly. Per-tag statistics let one run report every endpoint and every phase. Built-in HTML dashboard export. Very low load-generator overhead, which matters because it shares a laptop with the system under test."),
    ("JMeter - considered", "The most widely known and has the richest protocol and plug-in ecosystem, so it is the better choice for non-HTTP protocols or teams already invested in it. Against it here: JVM and GUI authoring, .jmx files are machine-generated XML that review poorly, and more CPU and memory per virtual user on a shared machine. Configuration-driven reuse across modules is clumsier than importing JS modules."),
    ("Artillery - considered", "YAML + JS, similar goals. k6 has stronger built-in metrics, tagged sub-metrics, thresholds and report. Artillery is a reasonable alternative for teams standardised on Node."),
    ("Gatling / Locust - considered", "Capable (Scala/Java and Python). No advantage here that outweighs k6's single-binary simplicity; Java/Scala build tooling would add weight."),
    ("Trade-offs accepted", "k6 does not run a browser (API level only) and has no GUI recorder. Resource monitoring is not built in, so a small PowerShell sampler (tools/monitor.ps1) records CPU and memory next to each run."),
])
kv(wb.create_sheet("Environment"), [
    ("Application under test", "Dotstrap backend API, unmodified code, local entrypoint"),
    ("Database", "Firestore emulator (firebase-tools) on 127.0.0.1:%s, project %s. No cloud database was read or written." % (env["emulatorPort"], env["emulatorProject"])),
    ("Authentication", "Real Google-signed Firebase ID tokens for 10 throwaway users (project %s), minted with the backend's own scripts/mint-test-token.ts; tokens last 1 hour; users deleted after the campaign." % env["firebaseAuthProject"]),
    ("AI providers", "Not exercised: no route that calls a model is in any scenario."),
    ("Load generator", "Grafana k6 v2.4.0 on the same machine"),
    ("Hardware", "Intel Core i5-1035G4, 4 cores / 8 threads, 1.1 GHz base; 7.7 GB RAM; Windows 11 Home"),
    ("Network", "localhost loopback"),
    ("Rate limiting", "Raised to %s requests/min per client for the runs; the production default is 60/min per client, which would answer 429 to a single load generator." % f"{env['rateLimitPerMinute']:,}"),
    ("Requirements basis", catalog["thresholdBasis"] + ". No numeric SLO is ratified for Dotstrap; all latency thresholds are tester proposals."),
    ("Main limitation", "Load generator, application and emulator compete for the same CPU and memory. Use results to compare modules and find the first limit, not as production capacity."),
])
wb.save(OUT)
print("wrote", OUT)
