// Authentication / session management: a pool of real, Google-signed Firebase ID tokens written by tools/seed.mjs.
// Tokens are never in source control (results/.tokens.json is git-ignored) and expire after one hour.
import { SharedArray } from "k6/data";
import encoding from "k6/encoding";
import exec from "k6/execution";

export const users = new SharedArray("users", function () {
  return JSON.parse(open("../results/.tokens.json")).users;
});

// Each virtual user is one person: VU 1 -> account 1, VU 2 -> account 2 ... wrapping around.
export function userForVu() {
  return users[(exec.vu.idInTest - 1) % users.length];
}

export function randomUser() {
  return users[Math.floor(Math.random() * users.length)];
}

function expiryOf(token) {
  const payload = JSON.parse(encoding.b64decode(token.split(".")[1], "rawurl", "s"));
  return payload.exp * 1000;
}

// Called from setup(): refuse to start a run whose tokens would expire part-way through it,
// because that would show up as a wall of 401s and be mistaken for an application problem.
export function assertTokensOutliveRun(runSeconds) {
  const needUntil = Date.now() + (runSeconds + 60) * 1000;
  const weakest = Math.min(...users.map((u) => expiryOf(u.token)));
  if (weakest < needUntil) {
    throw new Error(
      `Test tokens expire in ${Math.round((weakest - Date.now()) / 1000)} s but this run needs ${runSeconds + 60} s. ` +
        "Run `node tools/seed.mjs` to mint fresh tokens.",
    );
  }
}
