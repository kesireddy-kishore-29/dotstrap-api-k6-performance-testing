// Builds the results report and results.json for a campaign:
//   node tools/report.mjs results/<campaign>
// Tables and charts come only from the campaign's files. The written analysis is read from
// results/<campaign>/analysis.html (authored after reading the numbers) and inserted into the report.
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { join, resolve, basename } from "node:path";
import {
  ROOT, workloads, catalog, environments, phaseNames, loadCampaign, group, median, fmtMs, fmtPct, status, PROFILE_ORDER, CORES, phaseWindows, profileSeconds,
} from "./lib/results.mjs";

const dir = resolve(process.argv[2] ?? "results/2026-12-31_campaign");
const campaign = basename(dir);
const runs = loadCampaign(dir);
if (!runs.length) { console.error("no runs found in", dir); process.exit(1); }
const MODS = Object.values(catalog.modules);
const num = (v, d = 0) => (v == null || Number.isNaN(v) ? "-" : v.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d }));
const f1 = (v) => (v == null ? "-" : v.toFixed(1));

// ---------- tiny SVG charts ----------
function bars(title, items, fmt, color = "#2f6fdb", note = "") {
  const W = 620, rowH = 28, left = 210, mx = Math.max(...items.map((i) => i[1] ?? 0), 1e-9);
  const g = items.map(([label, v], i) => {
    const w = Math.max(2, ((W - left - 100) * (v ?? 0)) / mx), y = 8 + i * rowH;
    return `<text x="${left - 8}" y="${y + 16}" text-anchor="end" font-size="12">${label}</text><rect x="${left}" y="${y + 2}" width="${w}" height="17" fill="${color}" rx="2"/><text x="${left + w + 6}" y="${y + 16}" font-size="12">${fmt(v)}</text>`;
  }).join("");
  return `<figure><figcaption><b>${title}</b></figcaption><svg width="${W}" height="${items.length * rowH + 16}">${g}</svg>${note ? `<small>${note}</small>` : ""}</figure>`;
}
const PAL = ["#2f6fdb", "#d9534f", "#2e9e6b", "#d98200", "#7b57c9"];
function lines(title, xLabels, series, fmt, note = "") {
  const W = 620, H = 230, L = 62, R = 130, T = 14, B = 44;
  const all = series.flatMap((s) => s.values).filter((v) => v != null);
  const mx = Math.max(...all, 1e-9);
  const x = (i) => L + ((W - L - R) * i) / Math.max(1, xLabels.length - 1), y = (v) => T + (H - T - B) * (1 - v / mx);
  let g = [0, 0.25, 0.5, 0.75, 1].map((f) => `<line x1="${L}" x2="${W - R}" y1="${y(mx * f)}" y2="${y(mx * f)}" stroke="#e3e6ea"/><text x="${L - 6}" y="${y(mx * f) + 4}" text-anchor="end" font-size="11">${fmt(mx * f)}</text>`).join("");
  g += xLabels.map((l, i) => `<text x="${x(i)}" y="${H - B + 16}" text-anchor="middle" font-size="11">${l}</text>`).join("");
  series.forEach((s, si) => {
    const pts = s.values.map((v, i) => (v == null ? null : `${x(i)},${y(v)}`)).filter(Boolean).join(" ");
    g += `<polyline points="${pts}" fill="none" stroke="${PAL[si % 5]}" stroke-width="2"/>` + s.values.map((v, i) => (v == null ? "" : `<circle cx="${x(i)}" cy="${y(v)}" r="3" fill="${PAL[si % 5]}"/>`)).join("");
    g += `<text x="${W - R + 8}" y="${T + 14 + si * 16}" font-size="12" fill="${PAL[si % 5]}">&#9632; ${s.name}</text>`;
  });
  return `<figure><figcaption><b>${title}</b></figcaption><svg width="${W}" height="${H}">${g}</svg>${note ? `<small>${note}</small>` : ""}</figure>`;
}

// ---------- tables ----------
const cls = (st) => (st.startsWith("PASS") ? "pass" : st.startsWith("OBSERVED") ? "obs" : "fail");
function resultsTable(mod) {
  const body = PROFILE_ORDER.map((p) => {
    const rs = group(runs, mod.id, p);
    if (!rs.length) return "";
    const med = (f) => median(rs.map(f));
    const st = status(rs, p);
    return `<tr><td>${workloads.profiles[p].type}</td><td>${rs.length}</td><td>${Math.max(...rs.map((r) => r.vusPeak))}</td><td>${num(med((r) => r.reqs))}</td><td>${num(med((r) => r.rps), 1)}</td>
      <td>${fmtMs(med((r) => r.duration.avg))}</td><td>${fmtMs(med((r) => r.duration.med))}</td><td>${fmtMs(med((r) => r.duration.p90))}</td><td>${fmtMs(med((r) => r.duration.p95))}</td><td>${fmtMs(med((r) => r.duration.p99))}</td><td>${fmtMs(Math.max(...rs.map((r) => r.duration.max)))}</td>
      <td>${fmtMs(med((r) => r.connecting.avg))}</td><td>${fmtPct(med((r) => r.failedRate))}</td><td>${fmtPct(med((r) => r.checksRate))}</td><td>${f1(med((r) => r.dataReceivedMB))}</td><td class="${cls(st)}">${st}</td></tr>`;
  }).join("");
  return `<table><tr><th>Type</th><th>Runs</th><th>Peak VUs</th><th>Requests</th><th>Req/s</th><th>Avg</th><th>Median</th><th>p90</th><th>p95</th><th>p99</th><th>Max</th><th>Connect (avg)</th><th>Failed</th><th>Checks ok</th><th>Recv MB</th><th>Status</th></tr>${body}</table>
  <small>With several runs, each figure is the median of the runs (Max is the largest). VU = virtual user. Connect = time to open the connection (k6 reuses connections, so it is near zero).</small>`;
}
function endpointTable(mod, profile) {
  const rs = group(runs, mod.id, profile);
  if (!rs.length) return "";
  const names = Object.keys(rs[0].endpoints);
  const rows = names.map((n) => {
    const m = (k) => median(rs.map((r) => r.endpoints[n]?.[k]));
    return `<tr><td>${n}</td><td>${fmtMs(m("avg"))}</td><td>${fmtMs(m("med"))}</td><td>${fmtMs(m("p90"))}</td><td>${fmtMs(m("p95"))}</td><td>${fmtMs(m("p99"))}</td><td>${fmtMs(Math.max(...rs.map((r) => r.endpoints[n]?.max ?? 0)))}</td></tr>`;
  }).join("");
  return `<table class="narrow"><tr><th>Endpoint (${workloads.profiles[profile].type})</th><th>Avg</th><th>Median</th><th>p90</th><th>p95</th><th>p99</th><th>Max</th></tr>${rows}</table>`;
}
const gateText = (mod, p) => {
  if (workloads.profiles[p].gate === "survival") { const g = workloads.gates.survival; return `error rate < ${g.failedRate * 100} %, checks > ${g.checksRate * 100} %; latency observed, not enforced`; }
  const g = workloads.gates.strict; const parts = [`error rate < ${g.failedRate * 100} %`, `checks > ${g.checksRate * 100} %`];
  for (const [e, t] of Object.entries(mod.endpoints)) if (t.p95) parts.push(`${e} p95 < ${t.p95} ms${t.p99 ? `, p99 < ${t.p99} ms` : ""}`);
  for (const [e, t] of Object.entries(mod.customTrends)) parts.push(`${e} p95 < ${t.p95} ms`);
  return parts.join("; ");
};

// ---------- per-module analytics ----------
const sections = MODS.map((mod) => {
  let html = `<h3>${mod.id.toUpperCase()} - ${mod.name}</h3><p>${mod.objective}</p>${resultsTable(mod)}`;
  html += endpointTable(mod, "load") + endpointTable(mod, "stress");

  const loads = group(runs, mod.id, "load");
  if (loads.length > 1) {
    const p95s = loads.map((r) => r.duration.p95), spread = (Math.max(...p95s) - Math.min(...p95s)) / median(p95s);
    html += `<p><b>Repeatability (load, ${loads.length} runs).</b> Overall p95: ${p95s.map(fmtMs).join(" / ")} - spread ${(spread * 100).toFixed(0)} % of the median. Throughput: ${loads.map((r) => r.rps.toFixed(1)).join(" / ")} req/s.</p>`;
  }
  const st = group(runs, mod.id, "stress")[0];
  if (st) {
    const w = phaseWindows("stress").filter((x) => x.phase.endsWith("-vus"));
    const capped = (t) => (mod.oneAccountPerVu ? Math.min(t, 10) : t);
    html += lines(`${mod.name} - latency as users increase (stress)`, w.map((x) => `${capped(x.target)} VUs`),
      [{ name: "p95", values: w.map((x) => st.phases[x.phase]?.p95) }, { name: "p99", values: w.map((x) => st.phases[x.phase]?.p99) }], fmtMs,
      mod.oneAccountPerVu ? "This module is capped at 10 VUs (one per account), so the steps above 10 VUs repeat the same load." : "");
    const cpuRows = w.map((x) => { const b = st.resources?.byPhase?.[x.phase]; return `<tr><td>${capped(x.target)} VUs</td><td>${fmtMs(st.phases[x.phase]?.p95)}</td><td>${b ? b.backendCores?.toFixed(2) : "-"}</td><td>${b ? b.emulatorCores?.toFixed(2) : "-"}</td><td>${b ? b.k6Cores?.toFixed(2) : "-"}</td><td>${b ? b.systemCpu?.toFixed(0) + " %" : "-"}</td></tr>`; }).join("");
    html += `<table class="narrow"><tr><th>Stress step</th><th>p95</th><th>Backend (cores busy)</th><th>Emulator (cores)</th><th>k6 (cores)</th><th>Whole machine CPU</th></tr>${cpuRows}</table><small>"Cores busy" = process CPU time / wall time; the machine has ${CORES} logical processors. A single-threaded process cannot exceed 1.0. Each figure is time-weighted by the real interval between samples (5-13 s under load in this campaign) and aligned to the step by clock time (about +/- 3 s), so per-step values are approximate. The first campaign sampler assumed a fixed 2 s interval; its CPU values were recomputed from the sample time stamps (README, Known limitations).</small>`;
  }
  for (const sp of ["spike-flood", "spike"].map((p) => group(runs, mod.id, p)[0]).filter(Boolean)) {
    const ph = phaseNames(sp.profile);
    html += `<table class="narrow"><tr><th>${workloads.profiles[sp.profile].type}: phase</th><th>p95</th><th>p99</th><th>Max</th><th>Backend (cores)</th></tr>${ph.map((p) => `<tr><td>${p}</td><td>${fmtMs(sp.phases[p]?.p95)}</td><td>${fmtMs(sp.phases[p]?.p99)}</td><td>${fmtMs(sp.phases[p]?.max)}</td><td>${sp.resources?.byPhase?.[p]?.backendCores?.toFixed(2) ?? "-"}</td></tr>`).join("")}</table>${sp.dropped ? `<small>${num(sp.dropped)} iterations could not be started by the load generator (counted as dropped; they sent no requests).</small>` : ""}`;
  }
  const so = group(runs, mod.id, "soak")[0];
  if (so) {
    const ws = ["w1", "w2", "w3", "w4", "w5"];
    html += lines(`${mod.name} - soak: p95 per 2-minute window`, ws, [{ name: "p95", values: ws.map((w) => so.phases[w]?.p95) }, { name: "avg", values: ws.map((w) => so.phases[w]?.avg) }], fmtMs);
    const r = so.resources;
    html += `<p><b>Soak resources.</b> Backend memory ${num(r?.backendRamFirst)} MB at first sample, ${num(r?.backendRamLast)} MB at last (max ${num(r?.backendRamMax)} MB); emulator ${num(r?.emulatorRamFirst)} -> ${num(r?.emulatorRamLast)} MB. Lowest free machine RAM during the run: ${num(r?.freeRamMin)} MB.</p>`;
  }
  return html;
}).join("\n");

// ---------- cross-module charts ----------
const stressRps = MODS.map((m) => [`${m.id.toUpperCase()} ${m.name}`, group(runs, m.id, "stress")[0]?.rps ?? 0]);
const loadP95 = MODS.map((m) => [`${m.id.toUpperCase()} ${m.name}`, median(group(runs, m.id, "load").map((r) => r.duration.p95))]);
const baseP95 = MODS.map((m) => [`${m.id.toUpperCase()} ${m.name}`, group(runs, m.id, "baseline")[0]?.duration.p95 ?? 0]);

// ---------- overview table ----------
const overview = MODS.map((m) => `<tr><td>${m.id.toUpperCase()} ${m.name}</td>${PROFILE_ORDER.map((p) => { const rs = group(runs, m.id, p); const s = status(rs, p); return `<td class="${cls(s)}">${s.split(" (")[0]}</td>`; }).join("")}</tr>`).join("");

// Backend CPU cost per request, from saturated runs only (a lightly loaded process is dominated by idle overhead).
const costRows = [];
for (const mod of MODS) for (const p of ["stress", "spike-flood"]) for (const r of group(runs, mod.id, p)) {
  if (r.resources?.backendCoresAvg >= 0.5) costRows.push({ mod, r, cost: (r.resources.backendCoresAvg * 1000) / r.rps });
}
const costTable = `<h3>Backend CPU cost per request (saturated runs)</h3><table class="narrow"><tr><th>Module</th><th>Run</th><th>Backend cores busy</th><th>Requests/s</th><th>CPU per request</th><th>One-core ceiling implied</th></tr>${costRows.map(({ mod, r, cost }) => `<tr><td>${mod.id.toUpperCase()} ${mod.name}</td><td>${r.profile}-${r.n}</td><td>${r.resources.backendCoresAvg.toFixed(2)}</td><td>${num(r.rps, 0)}</td><td>${cost.toFixed(1)} ms</td><td>${num(1000 / cost, 0)} req/s</td></tr>`).join("")}</table><small>CPU per request = cores busy x 1000 / requests per second. If the backend is CPU-bound on one core, 1000 / cost predicts the throughput ceiling; compare with the measured Requests/s column.</small>`;

const analysisFile = join(dir, "analysis.html");
const analysis = existsSync(analysisFile) ? readFileSync(analysisFile, "utf8") : "<p><i>Analysis not yet written for this campaign.</i></p>";

const first = runs.map((r) => r.startedAt).sort()[0], last = runs.map((r) => r.endedAt).sort().at(-1);
const html = `<!doctype html><meta charset="utf-8"><title>Dotstrap API - Performance Test Report</title>
<style>body{font:15px/1.55 Segoe UI,Arial,sans-serif;max-width:1180px;margin:30px auto;padding:0 20px;color:#1b1f24}
h1{margin-bottom:4px}h2{margin-top:38px;border-bottom:2px solid #1f3a5f;padding-bottom:4px;color:#1f3a5f}h3{margin-top:30px;color:#1f3a5f}
table{border-collapse:collapse;width:100%;font-size:12.5px;margin:10px 0}th,td{border:1px solid #ccd;padding:4px 7px;text-align:right}th{background:#1f3a5f;color:#fff}
td:first-child,th:first-child{text-align:left}table.narrow{width:auto;min-width:520px}.pass{color:#0a7a2f;font-weight:600}.fail{color:#b3261e;font-weight:600}.obs{color:#8a5a00;font-weight:600}
.box{background:#eef3fa;border-left:4px solid #1f3a5f;padding:10px 14px;margin:14px 0}.warn{background:#fff4e5;border-left-color:#d98200}
figure{margin:14px 0}small{color:#555;display:block;margin-bottom:8px}code{background:#f1f3f5;padding:1px 4px;border-radius:3px}.fact{color:#0a5a2f;font-weight:600}.hyp{color:#8a5a00;font-weight:600}</style>
<h1>Dotstrap API - Performance Test Report</h1>
<small>Campaign ${campaign} &middot; ${first.slice(0, 16).replace("T", " ")} to ${last.slice(11, 16)} &middot; Tool: Grafana k6 &middot; ${runs.length} runs &middot; every figure below is read from the run files in <code>results/${campaign}/</code></small>

<h2>1. Outcome at a glance</h2>
<table><tr><th>Module</th>${PROFILE_ORDER.map((p) => `<th>${workloads.profiles[p].type}</th>`).join("")}</tr>${overview}</table>
<small>PASS = every proposed threshold held. OBSERVED = the profile has no latency gate (stress, spike): it passed if the service stayed correct and error-free, and its latency and throughput are reported as findings. FAIL = a proposed threshold was crossed.</small>
${bars("Throughput ceiling, stress run (requests per second, whole run)", stressRps, (v) => `${num(v, 0)} req/s`, "#2f6fdb", "Overall requests / run duration. Includes the ramp, so the sustained ceiling at the top step is higher than the average shown.")}
${bars("Baseline p95 latency (one user)", baseP95, fmtMs, "#2e9e6b")}
${bars("Load p95 latency (20 users, median of 3 runs)", loadP95, fmtMs, "#d98200")}

<h2>2. Requirements basis (read this before judging pass or fail)</h2>
<div class="box warn"><b>No numeric performance requirement has been ratified for Dotstrap.</b> The project's architecture document states this explicitly (master-backend-architecture.md section 3 and 57.4: numeric latency, availability and AI-response targets "are not ratified"). The only numbers in it (public profile p95 &lt; 500 ms, p99 &lt; 1 s) are labelled <i>illustrative</i>.
Every latency threshold in these tests is therefore <b>proposed by the tester</b> (${catalog.thresholdBasis}), chosen as a plausible interactive-use budget; none is a documented requirement. They are listed per scenario in the workbook and in <code>config/modules.json</code> and can be changed there.</div>

<h2>3. Test design</h2>
<table class="narrow"><tr><th>Type</th><th>Load shape</th><th>Think time</th><th>Purpose</th></tr>
${PROFILE_ORDER.map((p) => { const w = workloads.profiles[p]; return `<tr><td>${w.type}</td><td style="text-align:left">${w.stages.map((s) => (s.rate ? `${s.duration} at ${s.rate} rate` : `${s.duration} to ${s.target} VUs`)).join(" &rarr; ")} (${profileSeconds(p)} s)</td><td>${w.think ? "yes" : "none"}</td><td style="text-align:left">${w.purpose}</td></tr>`; }).join("")}</table>
<small>"base"/"peak" rates (iterations per second) per module are in <code>config/modules.json</code>. Modules whose users each own one account (M3) are capped at 10 VUs, the number of seeded accounts. Per-module think times, workflows and acceptance criteria: see the workbook.</small>

<h2>4. Results by module</h2>${sections}

<h2>5. Analysis</h2>${costTable}${analysis}

<h2>6. Execution record</h2>
<table class="narrow"><tr><th>Module</th><th>Run</th><th>Started</th><th>Ended</th><th>k6 exit</th><th>Sampler</th></tr>
${[...runs].sort((a, b) => a.startedAt.localeCompare(b.startedAt)).map((r) => `<tr><td>${r.module}</td><td>${r.profile}-${r.n}</td><td>${r.startedAt.slice(11, 19)}</td><td>${r.endedAt.slice(11, 19)}</td><td>${r.exitCode}</td><td>${r.resources ? (r.resources.legacySampler ? "v1 (re-timed)" : "v2") : "none"}</td></tr>`).join("")}</table>
<small>Exit 0 = all thresholds held; 99 = a threshold was crossed; anything else = the run itself failed. Sampler v1 assumed 2 s between samples (bug found in analysis; CPU recomputed from time stamps); v2 uses the real interval.</small>

<h2>7. Environment and limitations</h2>
<div class="box warn"><ul>
<li><b>One machine for everything.</b> k6, the backend and the Firestore emulator ran on one ${CORES}-thread, 7.7 GB laptop, competing for CPU and memory. Absolute figures are pessimistic and are <b>not production capacity</b>; compare modules and trends, not absolute numbers.</li>
<li><b>Emulator, not real Firestore.</b> No network or storage latency, no real write contention or billing behaviour.</li>
<li><b>Localhost network.</b> Real users add tens to hundreds of ms that are not here.</li>
<li><b>Rate limiter raised</b> for the runs (production: 60 requests/min per client), so it was not tested.</li>
<li><b>10 test accounts.</b> M3 cannot exceed 10 VUs; M1 and M2 reuse the same accounts, so caching may flatter reads.</li>
<li><b>Not tested:</b> AI routes (they spend money and send text to a vendor), payments, the deployed environment, browser rendering, anything on the public internet.</li>
<li><b>Soak is 10 minutes.</b> It can reveal drift and memory growth within that window; it cannot rule out slower leaks. The test tokens expire after 1 hour, which also bounds run length.</li>
<li><b>Repeats:</b> only the load profile was repeated (3 runs); everything else is a single run.</li>
</ul></div>
<p><small>Interactive per-run graphs: ${runs.sort((a, b) => a.module.localeCompare(b.module) || PROFILE_ORDER.indexOf(a.profile) - PROFILE_ORDER.indexOf(b.profile) || a.n - b.n).map((r) => `<a href="${campaign}/${r.module}/${r.profile}-${r.n}/dashboard.html">${r.module} ${r.profile}-${r.n}</a>`).join(" &middot; ")}</small></p>`;

writeFileSync(join(dir, "..", "Performance_Test_Report.html"), html);

// Normalised data for the workbook generator.
const out = { campaign, generatedFrom: dir, environment: environments.local, scenarios: [] };
for (const mod of MODS) for (const p of PROFILE_ORDER) {
  const rs = group(runs, mod.id, p);
  if (!rs.length) continue;
  const md = (f) => median(rs.map(f));
  const prof = workloads.profiles[p];
  const obs = [`${rs.length} run(s): ${num(md((r) => r.reqs))} requests, ${num(md((r) => r.rps), 1)} req/s, peak ${Math.max(...rs.map((r) => r.vusPeak))} VUs.`,
    `Latency (median of runs): avg ${fmtMs(md((r) => r.duration.avg))}, median ${fmtMs(md((r) => r.duration.med))}, p90 ${fmtMs(md((r) => r.duration.p90))}, p95 ${fmtMs(md((r) => r.duration.p95))}, p99 ${fmtMs(md((r) => r.duration.p99))}, max ${fmtMs(Math.max(...rs.map((r) => r.duration.max)))}.`,
    `Failed requests ${fmtPct(md((r) => r.failedRate))}; checks passed ${fmtPct(md((r) => r.checksRate))}.`];
  const bad = [...new Set(rs.flatMap((r) => r.breached))];
  if (bad.length) obs.push(`Thresholds crossed: ${bad.join("; ")}.`);
  const res = rs[0].resources;
  if (res) obs.push(`Average CPU in cores busy (time-weighted): backend ${res.backendCoresAvg?.toFixed(2)}, emulator ${res.emulatorCoresAvg?.toFixed(2)}, k6 ${res.k6CoresAvg?.toFixed(2)}; whole-machine CPU ${res.systemCpuAvg?.toFixed(0)} % avg of sampled moments, ${res.systemCpuMax?.toFixed(0)} % highest sample.`);
  out.scenarios.push({
    module: mod.id, moduleName: mod.name, profile: p, type: prof.type, id: `PT-${mod.id.toUpperCase()}-${p.toUpperCase()}`,
    objective: `${prof.purpose} Module goal: ${mod.objective}`, workflow: mod.workflow, routes: mod.routes.join("; "), data: mod.data,
    load: prof.executor ? `${prof.stages.map((s) => `${s.duration} at ${mod.arrival[s.rate]} iterations/s`).join(", ")} (open model: arrivals continue regardless of server speed; up to ${mod.arrival.maxVUs} VUs); no think time; repeats ${rs.length}` : `${prof.stages.map((s) => `${s.duration} to ${mod.oneAccountPerVu ? Math.min(s.target, 10) : s.target} VUs`).join(", ")}; think time ${prof.think ? mod.think.join("-") + " s" : "none"}; repeats ${rs.length}`,
    acceptance: `${gateText(mod, p)}  [${prof.gate === "strict" ? "PROPOSED thresholds, not ratified requirements" : "survival criteria proposed by tester"}]`,
    observations: obs.join(" "), status: status(rs, p), exitCodes: rs.map((r) => r.exitCode),
  });
}
writeFileSync(join(dir, "results.json"), JSON.stringify(out, null, 2));
console.log(`wrote ${join(dir, "..", "Performance_Test_Report.html")} and ${join(dir, "results.json")} (${runs.length} runs)`);
