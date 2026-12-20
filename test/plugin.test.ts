import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readUsage } from "../server/billing";
import { parseEnvValue, resolveApiKey, vibeHome } from "../server/credentials";

const BUDGET = {
  vibe_budget: {
    usage_percentage: 98.84,
    initial_budget: 300,
    currency: "USD",
    reset_at: "2027-01-01T00:00:00Z",
    payg_enabled: false,
    windows: [
      { name: "month", counts_for: "customer", amount: 300, used: 296.52, usage_percentage: 98.84, resets_at: "2027-01-01T00:00:00Z" },
    ],
  },
  api_budget: {
    usage_percentage: 63.1,
    initial_budget: 30,
    currency: "USD",
    reset_at: "2027-01-01T00:00:00Z",
    payg_enabled: false,
    windows: [{ name: "month", amount: 30, used: 18.93, usage_percentage: 63.1, resets_at: "2027-01-01T00:00:00Z" }],
  },
  merged: false,
};
const SUBSCRIPTION = { plan_name: "INDIVIDUAL", payg_enabled: false, vibe_payg_enabled: false, enterprise: false };

type Route = { status: number; body?: unknown; headers?: Record<string, string> };

function fakeFetch(routes: Record<string, Route>, seen: { url: string; auth: string | null; redirect?: string }[] = []) {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const href = String(url);
    const headers = new Headers(init?.headers);
    seen.push({ url: href, auth: headers.get("authorization"), redirect: init?.redirect });
    const path = href.replace("https://api.mistral.ai/v1/", "");
    const route = routes[path];
    if (!route) throw new TypeError("fetch failed");
    return new Response(route.body === undefined ? null : JSON.stringify(route.body), {
      status: route.status,
      headers: route.headers,
    });
  }) as typeof fetch;
}

test("maps both budgets to windows, balances, plan and pay-as-you-go", async () => {
  const seen: { url: string; auth: string | null; redirect?: string }[] = [];
  const report = await readUsage(
    "test-key",
    fakeFetch({ "billing/budget": { status: 200, body: BUDGET }, "billing/subscription": { status: 200, body: SUBSCRIPTION } }, seen),
  );
  assert.equal(report.status, "available");
  if (report.status !== "available") return;
  assert.equal(report.planLabel, "Individual");
  assert.deepEqual(
    report.windows.map((w) => [w.id, w.label, w.shortLabel, Math.round(w.usedPct ?? -1), w.resetsAt, w.tone]),
    [
      ["vibe-month", "Vibe Code (monthly)", "vibe", 99, "2027-01-01T00:00:00Z", "danger"],
      ["api-month", "API (monthly)", "api", 63, "2027-01-01T00:00:00Z", report.windows[1].tone],
    ],
  );
  assert.equal(Math.round(report.windows[0].remainingPct ?? -1), 1);
  assert.equal(report.balances?.[0].unit, "usd");
  assert.equal(report.balances?.[0].limit, 300);
  assert.ok(Math.abs((report.balances?.[0].remaining ?? 0) - 3.48) < 0.01);
  assert.deepEqual(report.details?.[0], { id: "vibe-payg", label: "Vibe pay-as-you-go", value: "Off", tone: "warning" });
  assert.deepEqual(report.details?.[1], { id: "privacy", label: "Check privacy settings", value: "https://chat.mistral.ai/work?profile_dialog=privacy" });
  // The key only goes to api.mistral.ai, as a bearer token, with redirects refused.
  assert.ok(seen.every((s) => s.url.startsWith("https://api.mistral.ai/v1/billing/")));
  assert.ok(seen.every((s) => s.auth === "Bearer test-key" && s.redirect === "error"));
});

test("a merged allowance is one window", async () => {
  const merged = { merged: true, usage_percentage: 40, initial_budget: 100, currency: "USD", reset_at: "2027-01-01T00:00:00Z" };
  const report = await readUsage("k", fakeFetch({ "billing/budget": { status: 200, body: merged }, "billing/subscription": { status: 500 } }));
  assert.equal(report.status, "available");
  if (report.status !== "available") return;
  assert.equal(report.windows.length, 1);
  assert.equal(report.windows[0].label, "Vibe + API");
  assert.equal(report.planLabel, undefined);
});

test("HTTP failures map to Paseo problems", async () => {
  const at = new Date("2026-12-20T00:00:00Z");
  const cases: [Route, unknown][] = [
    [{ status: 401 }, { status: "unavailable", problem: { kind: "rejected", status: 401 } }],
    [{ status: 403 }, "no_quota"],
    [{ status: 404 }, "no_quota"],
    [{ status: 429, headers: { "retry-after": "60" } }, { status: "error", error: "Mistral rate-limited the usage read.", retryAt: "2026-12-20T00:01:00.000Z" }],
    [{ status: 502 }, { status: "error", error: "Mistral billing API answered HTTP 502." }],
  ];
  for (const [route, expected] of cases) {
    const report = await readUsage("k", fakeFetch({ "billing/budget": route, "billing/subscription": { status: 200, body: SUBSCRIPTION } }), at);
    if (expected === "no_quota") {
      assert.equal(report.status === "unavailable" && report.problem.kind, "no_quota");
    } else {
      assert.deepEqual(report, expected);
    }
  }
});

test("network errors and bad shapes become errors, never throws, never leak the key", async () => {
  const down = await readUsage("secret-key", fakeFetch({}));
  assert.equal(down.status, "error");
  assert.ok(!JSON.stringify(down).includes("secret-key"));
  const bad = await readUsage("secret-key", fakeFetch({ "billing/budget": { status: 200, body: { vibe_budget: "nope" } } }));
  assert.equal(bad.status, "error");
  assert.ok(!JSON.stringify(bad).includes("secret-key"));
});

test("no budgets reported is no_quota", async () => {
  const report = await readUsage("k", fakeFetch({ "billing/budget": { status: 200, body: {} }, "billing/subscription": { status: 200, body: SUBSCRIPTION } }));
  assert.equal(report.status === "unavailable" && report.problem.kind, "no_quota");
});

test("dotenv parsing and key resolution follow Vibe's rules", async () => {
  assert.equal(parseEnvValue("# c\nexport MISTRAL_API_KEY='abc'\n", "MISTRAL_API_KEY"), "abc");
  assert.equal(parseEnvValue('MISTRAL_API_KEY="a b"', "MISTRAL_API_KEY"), "a b");
  assert.equal(parseEnvValue("MISTRAL_API_KEY=abc # note", "MISTRAL_API_KEY"), "abc");
  assert.equal(parseEnvValue("OTHER=1", "MISTRAL_API_KEY"), undefined);
  assert.equal(vibeHome({ VIBE_HOME: "/x/vibe" }), "/x/vibe");
  const dir = await mkdtemp(join(tmpdir(), "vibe-usage-test-"));
  try {
    await writeFile(join(dir, ".env"), "MISTRAL_API_KEY=from-file\n");
    assert.deepEqual(await resolveApiKey(dir, {}), { apiKey: "from-file", source: "file" });
    assert.deepEqual(await resolveApiKey(dir, { MISTRAL_API_KEY: "from-env" }), { apiKey: "from-env", source: "env" });
    assert.equal(await resolveApiKey(join(dir, "missing"), {}), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a nearly spent allowance never reads as 100% while budget is left", async () => {
  const body = {
    vibe_budget: {
      currency: "USD",
      windows: [{ name: "month", amount: 300, used: 298.48, usage_percentage: 99.4933, resets_at: "2027-01-01T00:00:00Z" }],
    },
    api_budget: {
      currency: "USD",
      windows: [{ name: "month", amount: 30, used: 30, usage_percentage: 100, resets_at: "2027-01-01T00:00:00Z" }],
    },
  };
  const report = await readUsage("k", fakeFetch({ "billing/budget": { status: 200, body }, "billing/subscription": { status: 500 } }));
  assert.equal(report.status, "available");
  if (report.status !== "available") return;
  assert.equal(report.windows[0].usedPct, 99.4);
  assert.equal(report.windows[0].remainingPct, 0.6);
  assert.equal(report.windows[1].usedPct, 100);
  assert.equal(report.windows[1].remainingPct, 0);
});

test("displayPct rounds to one decimal and keeps below-limit values under 99.5", async () => {
  const { displayPct } = await import("../server/billing");
  assert.equal(displayPct(63.108), 63.1);
  assert.equal(displayPct(99.49), 99.4);
  assert.equal(displayPct(99.96), 99.4);
  assert.equal(displayPct(99.2, true), 100);
  assert.equal(displayPct(100), 100);
  assert.equal(displayPct(null), null);
});
