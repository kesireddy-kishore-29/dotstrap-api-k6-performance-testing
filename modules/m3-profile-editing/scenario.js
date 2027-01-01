// MODULE 3 - Profile Editing (authenticated, version-guarded writes). Workflow and routes: config/modules.json -> m3.
// One virtual user owns one account (buildOptions caps VUs at the number of accounts).
import { check } from "k6";
import { Counter } from "k6/metrics";
import { buildOptions, profileSeconds, think } from "../../framework/config.js";
import { assertTokensOutliveRun, userForVu } from "../../framework/auth.js";
import { api } from "../../framework/http.js";

export const options = buildOptions("m3");
const staleRefused = new Counter("stale_saves_refused_409");

export function setup() {
  assertTokensOutliveRun(profileSeconds());
}

export default function () {
  const user = userForVu();

  const p = api("GET", "/api/v1/me/profile", { endpoint: "read_profile", user });
  check(p, { "read profile: 200": (r) => r.status === 200 });
  if (p.status !== 200) return think("m3");
  const version = p.json("version");

  const save = api("PUT", "/api/v1/me/links", { endpoint: "save_links", user, body: { expectedVersion: version, links: [], socials: [] } });
  check(save, {
    "save: 200": (r) => r.status === 200,
    "save: version went up by exactly one": (r) => r.status === 200 && r.json("version") === version + 1,
  });

  const f = api("GET", "/api/v1/me/front-desk", { endpoint: "read_front_desk", user });
  if (f.status === 200) {
    const saveFd = api("PUT", "/api/v1/me/front-desk", { endpoint: "save_front_desk", user, body: { enabled: false, instruction: "", expectedVersion: f.json("version") } });
    check(saveFd, { "save front desk: 200": (r) => r.status === 200 });
  }

  // The version guard: saving with an old version must be REFUSED (409), never accepted.
  if (Math.random() < 0.2) {
    const stale = api("PUT", "/api/v1/me/links", { endpoint: "save_stale", user, body: { expectedVersion: 0, links: [], socials: [] }, expect: [409] });
    check(stale, { "stale save: refused with 409": (r) => r.status === 409 });
    if (stale.status === 409) staleRefused.add(1);
  }

  think("m3");
}
