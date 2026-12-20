import {
  toneFromUsedPct,
  unavailable,
  windowFromUsedPct,
  type UsageBalance,
  type UsageDetail,
  type UsageReport,
  type UsageWindow,
} from "@getpaseo/plugin/server/usage";
import { z } from "zod";

/**
 * Mistral's public billing API, the same two reads Vibe's own account footer makes
 * (vibe/app_server/_billing.py): `/v1/billing/subscription` for the plan, `/v1/billing/budget`
 * for how much of each monthly allowance is used. The base is fixed so the key is only ever
 * sent to api.mistral.ai.
 */
export const API_BASE = "https://api.mistral.ai/v1";
/** Where Mistral lets you turn off training on your data (the link Vibe's /data-retention prints). */
export const PRIVACY_URL = "https://chat.mistral.ai/work?profile_dialog=privacy";
const TIMEOUT_MS = 10_000;

const WindowSchema = z.looseObject({
  name: z.string().optional(),
  amount: z.number().nullish(),
  used: z.number().nullish(),
  usage_percentage: z.number().nullish(),
  resets_at: z.string().nullish(),
});

const BudgetDetailSchema = z.looseObject({
  usage_percentage: z.number().nullish(),
  initial_budget: z.number().nullish(),
  currency: z.string().nullish(),
  reset_at: z.string().nullish(),
  payg_enabled: z.boolean().nullish(),
  windows: z.array(WindowSchema).nullish(),
});
type BudgetDetail = z.infer<typeof BudgetDetailSchema>;

const BudgetSchema = BudgetDetailSchema.extend({
  vibe_budget: BudgetDetailSchema.nullish(),
  api_budget: BudgetDetailSchema.nullish(),
  merged: z.boolean().nullish(),
});

const SubscriptionSchema = z.looseObject({
  plan_name: z.string().nullish(),
  vibe_payg_enabled: z.boolean().nullish(),
  payg_enabled: z.boolean().nullish(),
});
type Subscription = z.infer<typeof SubscriptionSchema>;

type Fetcher = typeof fetch;

interface Read<T> {
  status: number;
  body?: T;
  retryAfter?: string | null;
}

async function getJson<T>(fetcher: Fetcher, apiKey: string, path: string, schema: z.ZodType<T>): Promise<Read<T>> {
  const response = await fetcher(`${API_BASE}/${path}`, {
    method: "GET",
    headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) {
    return { status: response.status, retryAfter: response.headers.get("retry-after") };
  }
  const parsed = schema.safeParse(await response.json());
  if (!parsed.success) throw new Error(`unexpected ${path} response shape`);
  return { status: response.status, body: parsed.data };
}

function retryAtFrom(header: string | null | undefined, now: Date): string | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return new Date(now.getTime() + seconds * 1000).toISOString();
  const date = Date.parse(header);
  return Number.isNaN(date) ? undefined : new Date(date).toISOString();
}

/** One decimal for percents, whole cents for money: the API reports 15 significant digits. */
function round(value: number | null | undefined, digits: number): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * Percent used for display. Paseo shows whole percents (Math.round), so 99.5 would read as
 * "100% used" while budget is left. Below the limit, never report a value that rounds to 100.
 */
export function displayPct(raw: number | null | undefined, atLimit = false): number | null {
  if (raw === null || raw === undefined || !Number.isFinite(raw)) return null;
  if (atLimit || raw >= 100) return 100;
  return Math.min(round(Math.max(0, raw), 1) ?? 0, 99.4);
}

function windowLabel(name: string | undefined): string {
  switch (name) {
    case "month":
      return "monthly";
    case "week":
      return "weekly";
    case "day":
      return "daily";
    default:
      return name ?? "";
  }
}

function titleCase(value: string): string {
  return value
    .toLowerCase()
    .split(/[\s_]+/)
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(" ");
}

interface BudgetSlot {
  id: string;
  label: string;
  shortLabel: string;
  detail: BudgetDetail;
}

function mapSlot(slot: BudgetSlot, windows: UsageWindow[], balances: UsageBalance[]): void {
  const entries = slot.detail.windows?.length
    ? slot.detail.windows
    : [
        {
          name: undefined,
          amount: slot.detail.initial_budget,
          used: undefined,
          usage_percentage: slot.detail.usage_percentage,
          resets_at: slot.detail.reset_at,
        },
      ];
  for (const entry of entries) {
    const suffix = entry.name ? `-${entry.name}` : "";
    const atLimit =
      entry.used != null && entry.amount != null ? entry.used >= entry.amount : (entry.usage_percentage ?? 0) >= 100;
    const pct = displayPct(entry.usage_percentage, atLimit);
    const when = windowLabel(entry.name);
    const window = windowFromUsedPct({
      id: `${slot.id}${suffix}`,
      label: when ? `${slot.label} (${when})` : slot.label,
      shortLabel: slot.shortLabel,
      summary: true,
      utilizationPct: pct,
      resetsAt: entry.resets_at ?? slot.detail.reset_at ?? null,
      tone: toneFromUsedPct(pct),
    });
    // windowFromUsedPct computes 100 - used, which leaves float noise (1.0999999999999943).
    windows.push({ ...window, remainingPct: pct === null ? window.remainingPct : round(100 - pct, 1) });
    const currency = (slot.detail.currency ?? "").toUpperCase();
    const limit = entry.amount ?? null;
    if (currency === "USD" && limit !== null) {
      const used = round(entry.used ?? (entry.usage_percentage != null ? (entry.usage_percentage / 100) * limit : null), 2);
      balances.push({
        id: `${slot.id}${suffix}-usd`,
        label: `${slot.label} spend`,
        shortLabel: slot.shortLabel,
        unit: "usd",
        limit,
        used,
        remaining: used !== null ? round(Math.max(0, limit - used), 2) : null,
        resetsAt: entry.resets_at ?? slot.detail.reset_at ?? null,
        tone: toneFromUsedPct(pct),
      });
    }
  }
}

/** Build a Paseo usage report from the two billing reads. Exported for tests. */
export function toReport(budget: z.infer<typeof BudgetSchema>, subscription: Subscription | undefined): UsageReport {
  const windows: UsageWindow[] = [];
  const balances: UsageBalance[] = [];
  const slots: BudgetSlot[] = [];
  if (budget.merged) {
    // One shared allowance: the top-level fields describe it.
    slots.push({ id: "mistral", label: "Vibe + API", shortLabel: "all", detail: budget });
  } else {
    if (budget.vibe_budget) slots.push({ id: "vibe", label: "Vibe Code", shortLabel: "vibe", detail: budget.vibe_budget });
    if (budget.api_budget) slots.push({ id: "api", label: "API", shortLabel: "api", detail: budget.api_budget });
  }
  for (const slot of slots) mapSlot(slot, windows, balances);
  if (windows.length === 0) {
    return unavailable({ kind: "no_quota", detail: "Mistral reported no Vibe or API budget for this key." });
  }
  const details: UsageDetail[] = [];
  const payg = subscription?.vibe_payg_enabled ?? budget.vibe_budget?.payg_enabled ?? null;
  if (payg !== null) {
    details.push({
      id: "vibe-payg",
      label: "Vibe pay-as-you-go",
      value: payg ? "On" : "Off",
      tone: payg ? "default" : "warning",
    });
  }
  // Mistral exposes no API for the "use my data to improve models" setting; point at it instead.
  details.push({ id: "privacy", label: "Check privacy settings", value: PRIVACY_URL });
  return {
    status: "available",
    ...(subscription?.plan_name ? { planLabel: titleCase(subscription.plan_name) } : {}),
    windows,
    ...(balances.length ? { balances } : {}),
    ...(details.length ? { details } : {}),
  };
}

/** Read Mistral's billing API with one key and return a Paseo usage report. Never throws. */
export async function readUsage(apiKey: string, fetcher: Fetcher = fetch, now: Date = new Date()): Promise<UsageReport> {
  try {
    const [budget, subscription] = await Promise.all([
      getJson(fetcher, apiKey, "billing/budget", BudgetSchema),
      // The plan name is decoration: a failure here must not hide the budget.
      getJson(fetcher, apiKey, "billing/subscription", SubscriptionSchema).catch(() => undefined),
    ]);
    if (!budget.body) {
      switch (budget.status) {
        case 401:
          return unavailable({ kind: "rejected", status: 401 });
        case 403:
          return unavailable({
            kind: "no_quota",
            detail: "This key cannot read usage (needs the see_org_inference_usage permission).",
          });
        case 404:
          return unavailable({ kind: "no_quota", detail: "This Mistral platform does not serve the billing API." });
        case 429: {
          const retryAt = retryAtFrom(budget.retryAfter, now);
          return { status: "error", error: "Mistral rate-limited the usage read.", ...(retryAt ? { retryAt } : {}) };
        }
        default:
          return { status: "error", error: `Mistral billing API answered HTTP ${budget.status}.` };
      }
    }
    return toReport(budget.body, subscription?.body);
  } catch (error) {
    const name = error instanceof Error ? error.name : "Error";
    const reason = name === "TimeoutError" ? "timed out" : error instanceof Error ? error.message : "failed";
    // Never include the request or headers: they carry the key.
    return { status: "error", error: `Mistral usage read ${reason}.` };
  }
}
