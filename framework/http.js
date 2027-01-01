// The one place HTTP requests are made. Every request gets: a stable name (so /profiles/<handle> is one metric,
// not one per handle), an endpoint tag, the phase tag, the auth header, an explicit list of acceptable statuses
// (so a deliberate 401/404/409 is not counted as a failure), and sampled failure logging.
import http from "k6/http";
import { Counter } from "k6/metrics";
import { BASE_URL, phaseNow } from "./config.js";
import { logSampled } from "./log.js";

export const unexpectedStatus = new Counter("unexpected_status"); // tagged by endpoint and status

function build(method, path, o) {
  const headers = {};
  if (o.user) headers.authorization = `Bearer ${o.user.token}`;
  if (o.rawToken) headers.authorization = `Bearer ${o.rawToken}`;
  let body = null;
  if (o.body !== undefined) {
    body = JSON.stringify(o.body);
    headers["content-type"] = "application/json";
  }
  const expect = o.expect || [{ min: 200, max: 399 }];
  return {
    method,
    url: BASE_URL + path,
    body,
    params: {
      headers,
      tags: { endpoint: o.endpoint, phase: phaseNow(), name: `${method} ${o.name || path}` },
      responseCallback: http.expectedStatuses(...expect),
      timeout: o.timeout || "30s",
    },
    _expect: expect,
    _endpoint: o.endpoint,
  };
}

function inspect(res, r) {
  const ok = r._expect.some((e) => (typeof e === "number" ? res.status === e : res.status >= e.min && res.status <= e.max));
  if (!ok) {
    unexpectedStatus.add(1, { endpoint: r._endpoint, status: String(res.status) });
    logSampled(`${r._endpoint}:${res.status}`, "unexpected status", {
      endpoint: r._endpoint, status: res.status, error: res.error || undefined, body: String(res.body || "").slice(0, 160),
    });
  }
  return res;
}

export function api(method, path, o = {}) {
  const r = build(method, path, o);
  return inspect(http.request(r.method, r.url, r.body, r.params), r);
}

// Requests sent in parallel, as a browser does. `list` is [[method, path, options], ...]
export function apiBatch(list) {
  const built = list.map(([m, p, o]) => build(m, p, o));
  const res = http.batch(built.map((r) => ({ method: r.method, url: r.url, body: r.body, params: r.params })));
  return res.map((x, i) => inspect(x, built[i]));
}
