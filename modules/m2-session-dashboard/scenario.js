// MODULE 2 - Session & Dashboard (authenticated reads). Workflow and routes: config/modules.json -> m2.
import { check } from "k6";
import { Trend } from "k6/metrics";
import { buildOptions, profileSeconds, think } from "../../framework/config.js";
import { assertTokensOutliveRun, userForVu } from "../../framework/auth.js";
import { api, apiBatch } from "../../framework/http.js";

export const options = buildOptions("m2");
const dashboardTime = new Trend("dashboard_load_duration", true);

export function setup() {
  assertTokensOutliveRun(profileSeconds());
}

export default function () {
  const user = userForVu();
  const t0 = Date.now();

  const s = api("GET", "/api/v1/session", { endpoint: "session", user });
  check(s, {
    "session: 200": (r) => r.status === 200,
    "session: provisioned": (r) => r.status === 200 && r.json("provisioned") === true,
    "session: own handle": (r) => r.status === 200 && r.json("handle") === user.handle,
  });

  const [profile, desk, caps, rate] = apiBatch([
    ["GET", "/api/v1/me/profile", { endpoint: "me_profile", user }],
    ["GET", "/api/v1/me/front-desk", { endpoint: "front_desk", user }],
    ["GET", "/api/v1/me/capabilities", { endpoint: "capabilities", user }],
    ["GET", "/api/v1/me/credits/rate-card", { endpoint: "rate_card", user }],
  ]);
  check(profile, { "me/profile: 200": (r) => r.status === 200, "me/profile: own handle": (r) => r.status === 200 && r.json("handle") === user.handle });
  check(desk, { "front-desk: 200": (r) => r.status === 200 });
  check(caps, { "capabilities: 200": (r) => r.status === 200 });
  check(rate, { "rate-card: 200": (r) => r.status === 200 });
  dashboardTime.add(Date.now() - t0);

  // Security under load: a missing and a tampered token must still be refused.
  if (Math.random() < 0.05) {
    const anon = api("GET", "/api/v1/session", { endpoint: "session_no_token", expect: [401] });
    const bad = api("GET", "/api/v1/session", { endpoint: "session_bad_token", rawToken: `${user.token.slice(0, -4)}xxxx`, expect: [401] });
    check(anon, { "no token: 401": (r) => r.status === 401 });
    check(bad, { "tampered token: 401": (r) => r.status === 401 });
  }

  think("m2");
}
