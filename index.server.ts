import type { PluginServerContext } from "@getpaseo/plugin/server";
import { hashAccountKey, unavailable, type UsageAccount, type UsageScope } from "@getpaseo/plugin/server/usage";
import { z } from "zod";
import { readUsage } from "./server/billing";
import { resolveApiKey, vibeHome } from "./server/credentials";

/** Paseo's built-in Mistral Vibe provider. */
const PROVIDER_ID = "mistral-vibe";

/** What Paseo stores for an account: where to find the key, never the key. */
const AccountInput = z.object({ vibeHome: z.string().min(1) });

async function discover(scope: UsageScope): Promise<UsageAccount[]> {
  if (scope.kind === "session" && scope.provider !== PROVIDER_ID) return [];
  // A session may run with its own VIBE_HOME; global discovery uses the daemon's.
  const env = scope.kind === "session" ? { ...process.env, ...scope.env } : process.env;
  const home = vibeHome(env);
  const key = await resolveApiKey(home, env);
  if (!key) return [];
  return [
    {
      key: hashAccountKey(key.apiKey),
      label: "Mistral",
      harness: "Mistral Vibe",
      provider: PROVIDER_ID,
      input: { vibeHome: home },
    },
  ];
}

export default function contribute(server: PluginServerContext) {
  // Paseo removes registrations itself when the plugin stops.
  server.registerUsageSource({
    id: "mistral-vibe-usage",
    label: "Mistral Vibe",
    providers: [PROVIDER_ID],
    input: AccountInput,
    cacheTtlMs: 10 * 60_000,
    discover,
    async fetch(raw) {
      const input = AccountInput.parse(raw);
      const key = await resolveApiKey(input.vibeHome);
      if (!key) return unavailable({ kind: "no_quota", detail: "No MISTRAL_API_KEY found for Vibe." });
      return readUsage(key.apiKey);
    },
  });
  return () => {};
}
