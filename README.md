# Assignment B - Performance Test Framework for the Dotstrap API

One reusable performance-testing framework with three independently runnable modules, built on **Grafana k6**.
Every number in the report comes from files written by an actual run; nothing is typed in by hand.

| Deliverable | File |
|---|---|
| Scenario workbook (Summary + one sheet per module + tool choice + environment) | `Performance_Test_Scenarios.xlsx` |
| Results report: tables, charts, analysis, limitations | `results/Performance_Test_Report.html` |
| Raw results of every run (k6 summary, interactive dashboard, console log, CPU/RAM samples) | `results/<campaign>/<module>/<profile>-<n>/` |
| Framework and module scripts | `framework/`, `modules/`, `config/` |
| Summary files of the superseded pilot run (cited once in the report, section 5.6) | `results/_archive-pilot/` |

## What is tested

The **Dotstrap backend API** (a private project of the candidate), through its HTTP interface, on one PC: the real backend code with the database replaced by the **Firestore emulator**, and **real Google-signed sign-in tokens** that the backend verifies for real. No AI route is called (those cost money) and no cloud database is touched.

| Module | Workflow |
|---|---|
| **M1 Public Profile** | Anonymous visitors open a shared profile link (reads; unknown handle -> 404; no private data leaks). |
| **M2 Session & Dashboard** | A signed-in owner opens the app: session + four parallel reads; missing/tampered tokens must always be refused. |
| **M3 Profile Editing** | Version-guarded writes; every save must raise the version by one; a stale save must be refused with 409. |

Each module is run as seven test types: **smoke, baseline, load, stress, spike-flood, spike, soak** (definitions in `config/workloads.json`). `spike` is the open-model spike (arrival rate surges, then returns) and the valid recovery test; `spike-flood` is an earlier closed-model flood kept as a second measurement of saturated CPU cost (it cannot judge recovery; the reason is in the report).

**Requirements basis.** No numeric performance requirement is ratified for Dotstrap (its architecture document says so). All latency thresholds are therefore **proposed by the tester** and labelled that way everywhere; change them in `config/modules.json`.

## Architecture

```
config/                     <- everything that varies; no code, no secrets
  environments.json            targets (add "staging" here), ports, project paths
  workloads.json               test types: stages, think time, gate (strict | survival), campaign plan
  modules.json                 per module: workflow, routes, think time, PROPOSED thresholds
framework/                  <- shared k6 library; modules never repeat this logic
  config.js                    config + CLI overrides -> k6 options (stages, thresholds, tags)
  auth.js                      token pool, one account per virtual user, refuses runs that outlive the tokens
  http.js                      every request: stable name, endpoint + phase tags, expected statuses, sampled error logs
  log.js                       central JSON logging
modules/m1-.../scenario.js  <- ONLY the user workflow + functional checks (about 40 lines each)
modules/m2-.../scenario.js
modules/m3-.../scenario.js
tools/                      <- seed.mjs (test users + tokens), monitor.ps1 (CPU/RAM sampler),
                               report.mjs (HTML report + results.json), workbook.py (Excel)
run/                        <- perf.ps1 (single entry point), start-/stop-environment.ps1
results/<campaign>/<module>/<profile>-<n>/   <- raw results; results/Performance_Test_Report.html <- centralised report
```

A module is a few lines of options plus its workflow; load shapes, thresholds, auth, request handling and logging are shared. **Adding a module:** add an entry to `config/modules.json` and a `modules/<name>/scenario.js` that calls `buildOptions("<id>")`. **Adding a test type:** add a profile to `config/workloads.json`. **Adding an environment:** add an entry to `config/environments.json` and run with `-Env <name>`.

## Technology choice (short; full trade-offs in the workbook, sheet "Tool choice")

k6 over JMeter/Artillery/Gatling because workloads and checks are plain reviewable JavaScript, one small binary, a pass/fail exit code, tagged per-endpoint and per-phase statistics from a single run, a built-in HTML dashboard and very low generator overhead (the generator shares a laptop with the system under test). JMeter would be the better choice for non-HTTP protocols or a team already invested in it.

## Prerequisites (Windows)

- `k6` : `winget install GrafanaLabs.k6`
- Node 22+, Java (the Firestore emulator needs it), Firebase CLI (`npm i -g firebase-tools`)
- Python 3 with `openpyxl` (`pip install openpyxl`) - only to rebuild the workbook
- The Dotstrap repository, found through `projectDir` in `config/environments.json` (default `../../dotstrap-ui-design`, relative to this folder)
- `gcloud auth application-default login` once, as an account allowed to mint test tokens for the Firebase Auth project named in `environments.json` (`firebaseAuthProject`)

No installation step beyond the above: k6 scripts have no dependencies.

## Configuration

Everything lives in `config/*.json` (see Architecture). Command-line overrides for a single run: `-Env`, `-Module`, `-Profile`, `-Repeat` for `run\perf.ps1`; or directly `k6 run -e PROFILE=spike -e THINK=1 -e BASE_URL=http://host:port modules/m1-public-profile/scenario.js`.
Secrets: none in the repository. Test tokens are written to `results/.tokens.json` (git-ignored, one hour lifetime); do not publish that file.

## Run it

1. **Start the target** (two windows open: emulator, backend): `powershell -File run\start-environment.ps1` - wait about 30 s. Check `http://localhost:8787/healthz`.
2. **Run tests** - `run\perf.bat` (double-click) or `powershell -File run\perf.ps1` with options:

| Goal | Command |
|---|---|
| Everything: all modules, full campaign (about 85 min) | `run\perf.ps1` |
| Quick check that everything works (about 3 min) | `run\perf.ps1 -Profile smoke` |
| One module, one test type | `run\perf.ps1 -Module m2 -Profile load` |
| Repeat a test type | `run\perf.ps1 -Module m3 -Profile load -Repeat 5` |
| Add a run next to an existing run 1 (it becomes run 2) | `run\perf.ps1 -Module m2 -Profile soak -FirstRun 2 -Campaign <existing>` |
| Name the campaign folder | `run\perf.ps1 -Campaign my-run` |

   The runner mints fresh tokens for each module, runs k6 with a resource sampler beside it, writes `results/<campaign>/...`, and exits non-zero if a run errored. A run that crosses a threshold is reported (k6 exit code 99), which is the expected outcome of some stress runs.
3. **Build the report and workbook** from a campaign: `node tools\report.mjs results\<campaign>` then `python tools\workbook.py results\<campaign>`. (The narrative section of the report is read from `results/<campaign>/analysis.html`.)
4. **Stop the target and clean up:** `powershell -File run\stop-environment.ps1`, then `node tools\seed.mjs cleanup` (deletes the throwaway test users from Firebase Auth).

## Changing the workload

Edit `config/workloads.json`: each profile is a list of `{duration, target, phase}` stages (target = virtual users), `think` (pauses on/off) and `gate` (`strict` = latency + error thresholds enforced; `survival` = only correctness and error rate enforced). Phase names are tagged on every request, so the report can show latency per stage (for example `spike` vs `recovery`, soak windows `w1`..`w5`). Thresholds per endpoint are in `config/modules.json`.

## Known limitations

Full list: section 7 of the report. In short:
- Load generator, backend and Firestore emulator share one laptop; the emulator is not real Firestore; localhost network; rate limiter raised. Absolute numbers are not production capacity.
- Stress results varied by more than 30 % between two sessions on the same machine (see report 5.6): compare modules inside one campaign, and treat absolute stress figures as order-of-magnitude. Only the load profile was repeated (3 runs); an M2 soak was repeated once.
- Ten test accounts only: M3 is capped at 10 virtual users, so concurrent editing of one profile was not tested.
- The authenticated modules make a small number of real calls to Google's token-revocation service (the backend checks revocation at most once per token per window). Not an issue at this scale, but it means those runs are not fully offline.
- Not tested: AI routes (they spend money and send text to a vendor), payments, the deployed environment, browser rendering, the production rate limiter.
- The resource sampler of the first 24 runs assumed 2 s between samples (real spacing was 4-13 s under load). Its CPU values were recomputed from time stamps (averages only, no peaks); the sampler is fixed and the later runs use the corrected one. Marked "v1 (re-timed)" in the report's execution record.
- k6 itself reached about one core in the M1 stress runs, so M1's ceiling may be partly the generator's.
- Soak is 10 minutes; test tokens last 1 hour, which also bounds run length.
- Windows-only runner scripts (PowerShell). The k6 scripts themselves are portable.
