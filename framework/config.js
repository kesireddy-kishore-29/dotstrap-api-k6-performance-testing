// Turns config/*.json + command-line overrides into k6 options. This is the only place that knows how
// workloads, thresholds and module settings combine, so a module script stays a few lines of options + workflow.
//
// Overrides (all optional):  -e ENV=local  -e BASE_URL=...  -e PROFILE=load  -e THINK=0|1
import exec from "k6/execution";
import { sleep } from "k6";
import { users } from "./auth.js";

const workloads = JSON.parse(open("../config/workloads.json"));
const catalog = JSON.parse(open("../config/modules.json"));
const environments = JSON.parse(open("../config/environments.json"));

export const ENV_NAME = __ENV.ENV || "local";
if (!environments[ENV_NAME]) throw new Error(`Unknown ENV '${ENV_NAME}'. Known: ${Object.keys(environments).filter((k) => !k.startsWith("_")).join(", ")}`);
export const BASE_URL = __ENV.BASE_URL || environments[ENV_NAME].baseUrl;
export const PROFILE_NAME = __ENV.PROFILE || "load";
export const profile = workloads.profiles[PROFILE_NAME];
if (!profile) throw new Error(`Unknown PROFILE '${PROFILE_NAME}'. Known: ${Object.keys(workloads.profiles).join(", ")}`);
export const THINK = __ENV.THINK !== undefined ? Number(__ENV.THINK) : profile.think ? 1 : 0;

export function moduleDef(id) {
  return catalog.modules[id];
}

// Seconds covered by the profile's stages.
export function profileSeconds() {
  return profile.stages.reduce((s, st) => s + toSeconds(st.duration), 0);
}
function toSeconds(d) {
  const m = /^(\d+)(s|m)$/.exec(d);
  return Number(m[1]) * (m[2] === "m" ? 60 : 1);
}

// Phase boundaries (cumulative end time of each named stage), used to tag every request with the phase it was sent in.
const boundaries = [];
let acc = 0;
for (const st of profile.stages) {
  acc += toSeconds(st.duration) * 1000;
  boundaries.push({ phase: st.phase, endMs: acc });
}
export function phaseNow() {
  const elapsed = Date.now() - exec.scenario.startTime;
  for (const b of boundaries) if (elapsed < b.endMs) return b.phase;
  return boundaries[boundaries.length - 1].phase;
}

// Pause between user actions, scaled by THINK (0 = none).
export function think(moduleId) {
  const [lo, hi] = moduleDef(moduleId).think;
  const seconds = (lo + Math.random() * (hi - lo)) * THINK;
  if (seconds > 0) sleep(seconds);
}

export function buildOptions(moduleId) {
  const mod = moduleDef(moduleId);
  const cap = (n) => (mod.oneAccountPerVu ? Math.min(n, users.length) : n);
  const gate = workloads.gates[profile.gate];
  const strict = profile.gate === "strict";

  const thresholds = {
    http_req_failed: [`rate<${gate.failedRate}`],
    checks: [`rate>${gate.checksRate}`],
  };
  // Every endpoint gets a threshold entry: a real one when the profile enforces latency, otherwise an
  // always-true one, because k6 only records per-tag statistics for a tag that has a threshold.
  for (const [endpoint, t] of Object.entries(mod.endpoints)) {
    const rules = [];
    if (strict && t.p95) rules.push(`p(95)<${t.p95}`);
    if (strict && t.p99) rules.push(`p(99)<${t.p99}`);
    thresholds[`http_req_duration{endpoint:${endpoint}}`] = rules.length ? rules : ["p(95)>=0"];
  }
  for (const [name, t] of Object.entries(mod.customTrends)) {
    thresholds[name] = strict && t.p95 ? [`p(95)<${t.p95}`] : ["p(95)>=0"];
  }
  for (const phase of new Set(profile.stages.map((s) => s.phase))) {
    thresholds[`http_req_duration{phase:${phase}}`] = ["p(95)>=0"];
  }

  thresholds.dropped_iterations = ["count>=0"]; // iterations the generator could not start (open-model profiles)

  if (profile.executor === "ramping-arrival-rate") {
    // Open model: iterations ARRIVE at a set rate whether or not the server keeps up. Rates per module: config/modules.json -> arrival.
    const a = mod.arrival;
    return {
      scenarios: {
        default: {
          executor: "ramping-arrival-rate", startRate: a[profile.stages[0].rate], timeUnit: "1s",
          preAllocatedVUs: cap(a.preAllocatedVUs), maxVUs: cap(a.maxVUs),
          stages: profile.stages.map((s) => ({ duration: s.duration, target: a[s.rate] })),
        },
      },
      thresholds,
      summaryTrendStats: ["avg", "min", "med", "max", "p(90)", "p(95)", "p(99)"],
      tags: { module: moduleId, profile: PROFILE_NAME, env: ENV_NAME },
      userAgent: "dotstrap-perf-framework/1.0",
    };
  }

  return {
    stages: profile.stages.map((s) => ({ duration: s.duration, target: cap(s.target) })),
    thresholds,
    summaryTrendStats: ["avg", "min", "med", "max", "p(90)", "p(95)", "p(99)"],
    tags: { module: moduleId, profile: PROFILE_NAME, env: ENV_NAME },
    userAgent: "dotstrap-perf-framework/1.0",
  };
}
