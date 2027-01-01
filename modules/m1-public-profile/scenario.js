// MODULE 1 - Public Profile (anonymous). Workflow and routes: config/modules.json -> m1.
import { check } from "k6";
import { buildOptions } from "../../framework/config.js";
import { randomUser } from "../../framework/auth.js";
import { api } from "../../framework/http.js";
import { think } from "../../framework/config.js";

export const options = buildOptions("m1");

export default function () {
  const handle = randomUser().handle; // visitors view a spread of profiles

  const res = api("GET", `/api/v1/profiles/${handle}`, { endpoint: "profile", name: "/api/v1/profiles/:handle" });
  check(res, {
    "profile: status 200": (r) => r.status === 200,
    "profile: right handle": (r) => r.status === 200 && r.json("handle") === handle,
    "profile: no private data (no email)": (r) => r.status === 200 && !("email" in r.json()),
  });

  if (Math.random() < 0.1) {
    // A mistyped handle must be a clean 404.
    const miss = api("GET", `/api/v1/profiles/nobodyhere${Math.floor(Math.random() * 1e6)}`, {
      endpoint: "profile_missing", name: "/api/v1/profiles/:unknown", expect: [404],
    });
    check(miss, { "missing profile: status 404": (r) => r.status === 404 });
  }

  if (Math.random() < 0.05) {
    const h = api("GET", "/healthz", { endpoint: "health" });
    check(h, { "health: status 200": (r) => r.status === 200 });
  }

  think("m1");
}
