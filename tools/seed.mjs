// Creates the test users the load test needs, and writes their sign-in tokens to results/.tokens.json.
//
//   node tools/seed.mjs            -> 10 users (perf-user-01 ... perf-user-10)
//   node tools/seed.mjs 25         -> 25 users
//   node tools/seed.mjs cleanup    -> deletes the users from Firebase Auth
//
// What it does for each user:
//   1. mints a real Google-signed ID token (the backend's own scripts/mint-test-token.ts),
//   2. calls POST /api/v1/account so the user exists in the (emulated) database and owns a public handle.
//
// Tokens last one hour. Re-run this script to get fresh ones. The tokens file is NOT a deliverable:
// it is listed in .gitignore and must not be uploaded.

import { execFileSync } from "node:child_process";
import { writeFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const envName = process.env.ENV ?? "local";
const cfg = JSON.parse(readFileSync(join(root, "config", "environments.json"), "utf8"))[envName];
if (!cfg) throw new Error(`Unknown ENV ${envName}`);
const PROJECT = process.env.DOTSTRAP_PROJECT_DIR ?? resolve(root, cfg.projectDir);
const BACKEND = join(PROJECT, "backend");
const BASE = process.env.BASE_URL ?? cfg.baseUrl;
const AUTH_PROJECT = cfg.firebaseAuthProject;
const OUT = resolve(here, "..", "results", ".tokens.json");
const arg = process.argv[2] ?? "10";

const uid = (n) => `perf-user-${String(n).padStart(2, "0")}`;

function run(script, args) {
  return execFileSync(
    process.execPath,
    ["--env-file=.env.local", "--import", "tsx", script, ...args],
    {
      cwd: BACKEND,
      env: { ...process.env, DOTSTRAP_ALLOW_REAL_AUTH: AUTH_PROJECT },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
}

if (arg === "cleanup") {
  // Deletes only the users this tool created (uid prefix perf-user-). Firebase Auth only;
  // the emulated database is thrown away when the emulator stops.
  const code = `
    import { initializeApp, applicationDefault } from "firebase-admin/app";
    import { getAuth } from "firebase-admin/auth";
    const app = initializeApp({ projectId: "${AUTH_PROJECT}", credential: applicationDefault(), serviceAccountId: process.env.DOTSTRAP_DEV_AUTH_SA });
    const auth = getAuth(app);
    const ids = Array.from({ length: 200 }, (_, i) => "perf-user-" + String(i + 1).padStart(2, "0"));
    const r = await auth.deleteUsers(ids);
    console.log(JSON.stringify({ requestedUids: ids.length, apiReportedSuccess: r.successCount, apiReportedFailure: r.failureCount }));
  `;
  const tmp = join(BACKEND, "scripts", "_perf-cleanup.mts");
  writeFileSync(tmp, code);
  try {
    console.log(run("scripts/_perf-cleanup.mts", []).trim());
  } finally {
    rmSync(tmp, { force: true });
  }
  process.exit(0);
}

const count = Number.parseInt(arg, 10);
if (!Number.isInteger(count) || count < 1 || count > 200) {
  console.error("usage: node tools/seed.mjs [count 1-200 | cleanup]");
  process.exit(1);
}

const users = [];
for (let n = 1; n <= count; n++) {
  const id = uid(n);
  const minted = JSON.parse(run("scripts/mint-test-token.ts", [id, `${id}@example.com`]));
  const handle = `perfuser${String(n).padStart(2, "0")}`;

  const res = await fetch(`${BASE}/api/v1/account`, {
    method: "POST",
    headers: { authorization: `Bearer ${minted.idToken}`, "content-type": "application/json" },
    body: JSON.stringify({ handle, displayName: `Perf User ${n}` }),
  });
  // 201 = created now. 409 = already there from an earlier run (fine, the emulator keeps it).
  if (res.status !== 201 && res.status !== 409) {
    console.error(`account creation failed for ${id}: HTTP ${res.status} ${await res.text()}`);
    process.exit(1);
  }
  users.push({ uid: id, handle, token: minted.idToken });
  console.log(`${id} ready (${res.status === 201 ? "created" : "already existed"}) handle=${handle}`);
}

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify({ createdAt: new Date().toISOString(), users }, null, 2));
console.log(`\nwrote ${users.length} users to ${OUT} (valid for about one hour)`);
