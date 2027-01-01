// Central logging. One JSON line per event on stdout/stderr so a run's console file can be grepped or parsed.
// Failures are SAMPLED (a few per virtual user and endpoint) so a failing run never floods the console.
const MAX_PER_KEY = 3;
const seen = {}; // per VU: each virtual user has its own JS runtime, so this is per-VU state

export function log(level, message, fields = {}) {
  console.log(JSON.stringify({ t: new Date().toISOString(), level, message, ...fields }));
}

export function logSampled(key, message, fields) {
  seen[key] = (seen[key] || 0) + 1;
  if (seen[key] <= MAX_PER_KEY) log("warn", message, { ...fields, sample: `${seen[key]}/${MAX_PER_KEY}` });
}
