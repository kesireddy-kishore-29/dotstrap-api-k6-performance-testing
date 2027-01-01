// Reads a campaign folder (results/<campaign>/<module>/<profile>-<n>/) into plain objects.
// Everything the report and the workbook say about performance comes through here, from the files k6 and the
// resource monitor wrote. Nothing is typed in by hand.
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
export const workloads = readJson(join(ROOT, "config", "workloads.json"));
export const catalog = readJson(join(ROOT, "config", "modules.json"));
export const environments = readJson(join(ROOT, "config", "environments.json"));
export const CORES = os.cpus().length;
export const PROFILE_ORDER = ["smoke", "baseline", "load", "stress", "spike-flood", "spike", "soak"];

const secs = (d) => { const m = /^(\d+)(s|m)$/.exec(d); return Number(m[1]) * (m[2] === "m" ? 60 : 1); };

export function phaseWindows(profile) {
  let t = 0; const out = [];
  for (const st of workloads.profiles[profile].stages) { out.push({ phase: st.phase, from: t, to: t + secs(st.duration), target: st.target }); t += secs(st.duration); }
  return out;
}
export const phaseNames = (profile) => [...new Set(workloads.profiles[profile].stages.map((s) => s.phase))];
export const profileSeconds = (p) => workloads.profiles[p].stages.reduce((s, st) => s + secs(st.duration), 0);

function parseCsv(file) {
  if (!existsSync(file)) return [];
  const [head, ...lines] = readFileSync(file, "utf8").trim().split(/\r?\n/);
  const cols = head.split(",");
  return lines.map((line) => {
    const cells = line.split(",");
    return Object.fromEntries(cols.map((c, i) => [c, c === "time" ? cells[i] : cells[i] === "" || cells[i] === undefined ? null : Number(cells[i])]));
  });
}
const toSec = (hms) => { const [h, m, s] = hms.split(":").map(Number); return h * 3600 + m * 60 + s; };
const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const max = (a) => (a.length ? Math.max(...a) : null);

function trend(m) {
  if (!m) return null;
  return { avg: m.avg, med: m.med, p90: m["p(90)"], p95: m["p(95)"], p99: m["p(99)"], max: m.max, min: m.min };
}

// ---- resource sampling ------------------------------------------------------------------------------------
// CPU is reported as "cores busy" = CPU seconds used / wall-clock seconds. Samples are not evenly spaced (the sampler
// itself slows down on a busy machine), so every figure is time-weighted by the real interval between samples.
//   New CSV (has dt_s): cpu pct already uses the real interval.
//   Old CSV (no dt_s, the first campaign): cpu pct was computed as if samples were 2 s apart; the real interval is
//   recovered from the time stamps (1 s resolution) and the figure corrected. Per-sample peaks are not trustworthy
//   in that case, so only time-weighted averages are reported.
function intervals(rows, key) {
  const legacy = rows.length && !("dt_s" in rows[0]);
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const pct = rows[i][key];
    if (pct === null || pct === undefined || Number.isNaN(pct)) continue;
    const t1 = toSec(rows[i].time);
    const dt = legacy ? t1 - toSec(rows[i - 1].time) : rows[i].dt_s;
    if (!(dt > 0)) continue;
    const cores = legacy ? (pct * 2 * CORES) / 100 / dt : (pct * CORES) / 100;
    out.push({ from: t1 - dt, to: t1, cores });
  }
  return out;
}
function weighted(ivs, from, to) {
  let w = 0, a = 0;
  for (const v of ivs) {
    const o = Math.min(to, v.to) - Math.max(from, v.from);
    if (o > 0) { w += o; a += o * v.cores; }
  }
  return w > 0 ? a / w : null;
}

function resourceSummary(rows, startedAt, profile) {
  if (!rows.length) return null;
  const col = (k) => rows.map((r) => r[k]).filter((v) => v !== null && v !== undefined && !Number.isNaN(v));
  const d = new Date(startedAt);
  const t0 = d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds() + 2; // k6 starts about 2 s after the runner stamps startedAt
  const total = profileSeconds(profile);
  const iv = { backend: intervals(rows, "backend_cpu_pct"), emulator: intervals(rows, "emulator_cpu_pct"), k6: intervals(rows, "k6_cpu_pct") };
  const sys = rows.map((r) => ({ t: toSec(r.time) - t0, v: r.system_cpu_pct })).filter((x) => x.v != null);
  const sysAvg = (from, to) => avg(sys.filter((x) => x.t >= from && x.t < to).map((x) => x.v));
  const s = {
    legacySampler: !("dt_s" in rows[0]), samples: rows.length, sampleSpacingAvgSec: rows.length > 1 ? (toSec(rows.at(-1).time) - toSec(rows[0].time)) / (rows.length - 1) : null,
    systemCpuAvg: sysAvg(0, total), systemCpuMax: max(sys.map((x) => x.v)),
    backendCoresAvg: weighted(iv.backend, t0, t0 + total), emulatorCoresAvg: weighted(iv.emulator, t0, t0 + total), k6CoresAvg: weighted(iv.k6, t0, t0 + total),
    backendRamFirst: col("backend_ram_mb")[0] ?? null, backendRamLast: col("backend_ram_mb").at(-1) ?? null, backendRamMax: max(col("backend_ram_mb")),
    emulatorRamFirst: col("emulator_ram_mb")[0] ?? null, emulatorRamLast: col("emulator_ram_mb").at(-1) ?? null,
    freeRamMin: Math.min(...col("free_ram_mb")),
    byPhase: {},
  };
  for (const w of phaseWindows(profile)) {
    s.byPhase[w.phase] = {
      systemCpu: sysAvg(w.from, w.to),
      backendCores: weighted(iv.backend, t0 + w.from, t0 + w.to),
      emulatorCores: weighted(iv.emulator, t0 + w.from, t0 + w.to),
      k6Cores: weighted(iv.k6, t0 + w.from, t0 + w.to),
    };
  }
  return s;
}

export function loadRun(dir, module, folder) {
  const cut = folder.lastIndexOf("-");
  const profile = folder.slice(0, cut), n = folder.slice(cut + 1);
  const sumFile = join(dir, module, folder, "summary.json");
  if (!existsSync(sumFile)) return null;
  const meta = readJson(join(dir, module, folder, "meta.json"));
  const mt = readJson(sumFile).metrics;
  const breached = []; const evaluated = [];
  const phases = {}; const endpoints = {};
  for (const [k, v] of Object.entries(mt)) {
    for (const [expr, isBreached] of Object.entries(v.thresholds || {})) {
      if (/>=0$/.test(expr)) continue; // bookkeeping thresholds that only make k6 record per-tag statistics
      evaluated.push(`${k} ${expr}`); if (isBreached) breached.push(`${k} ${expr}`);
    }
    let m;
    if ((m = /^http_req_duration\{phase:(.+)\}$/.exec(k))) phases[m[1]] = trend(v);
    if ((m = /^http_req_duration\{endpoint:(.+)\}$/.exec(k))) endpoints[m[1]] = trend(v);
  }
  const rows = parseCsv(join(dir, module, folder, "resources.csv"));
  return {
    module, profile, n: Number(n), exitCode: meta.exitCode, startedAt: meta.startedAt, endedAt: meta.endedAt,
    vusPeak: mt.vus_max?.value, reqs: mt.http_reqs?.count, rps: mt.http_reqs?.rate, iterations: mt.iterations?.count,
    failedRate: mt.http_req_failed?.value, checksRate: mt.checks?.value,
    duration: trend(mt.http_req_duration), connecting: trend(mt.http_req_connecting), waiting: trend(mt.http_req_waiting),
    dataReceivedMB: mt.data_received?.count / 1e6, dataSentMB: mt.data_sent?.count / 1e6,
    unexpectedStatus: mt.unexpected_status?.count ?? 0, dropped: mt.dropped_iterations?.count ?? 0,
    custom: Object.fromEntries(Object.entries(mt).filter(([k]) => ["dashboard_load_duration", "save_duration"].includes(k)).map(([k, v]) => [k, trend(v)])),
    staleRefused: mt.stale_saves_refused_409?.count ?? null,
    phases, endpoints, breached, evaluated,
    resources: resourceSummary(rows, meta.startedAt, profile),
  };
}

export function loadCampaign(dir) {
  const runs = [];
  for (const module of ["m1", "m2", "m3"]) {
    const md = join(dir, module);
    if (!existsSync(md)) continue;
    for (const folder of readdirSync(md).filter((f) => statSync(join(md, f)).isDirectory())) {
      const r = loadRun(dir, module, folder);
      if (r) runs.push(r);
    }
  }
  return runs;
}

export const median = (a) => { const s = [...a].sort((x, y) => x - y); const h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };
export const fmtMs = (v) => (v == null || Number.isNaN(v) ? "-" : v >= 1000 ? `${(v / 1000).toFixed(2)} s` : v >= 100 ? `${v.toFixed(0)} ms` : `${v.toFixed(1)} ms`);
export const fmtPct = (v) => (v == null ? "-" : `${(v * 100).toFixed(2)} %`);
export const group = (runs, module, profile) => runs.filter((r) => r.module === module && r.profile === profile).sort((a, b) => a.n - b.n);

// Pass / fail / observed status of a profile for a module (all repeats).
export function status(rs, profile) {
  if (!rs.length) return "NOT RUN";
  const survival = workloads.profiles[profile].gate === "survival";
  const bad = rs.filter((r) => r.exitCode !== 0 && r.exitCode !== 99);
  if (bad.length) return "ERROR (run did not complete)";
  const failed = rs.filter((r) => r.exitCode === 99);
  if (failed.length) return survival ? `FAIL (survival limits crossed in ${failed.length}/${rs.length})` : `FAIL (${failed.length}/${rs.length} runs crossed proposed thresholds)`;
  return survival ? `OBSERVED (survived; ${rs.length} run${rs.length > 1 ? "s" : ""})` : `PASS (${rs.length}/${rs.length} run${rs.length > 1 ? "s" : ""})`;
}
