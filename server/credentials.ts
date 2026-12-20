import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

/** The environment variable Vibe's default Mistral provider reads its key from. */
export const API_KEY_ENV = "MISTRAL_API_KEY";

export interface ResolvedKey {
  apiKey: string;
  /** Where the key came from, for labels and logs. Never the key itself. */
  source: "env" | "file";
}

/** Vibe's home: `$VIBE_HOME`, else `~/.vibe` (same rule as vibe/utils/vibe_home.py). */
export function vibeHome(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env.VIBE_HOME?.trim();
  return fromEnv ? fromEnv : join(homedir(), ".vibe");
}

/** Parse a dotenv file just far enough to find one key. Supports `export`, quotes and comments. */
export function parseEnvValue(text: string, name: string): string | undefined {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match || match[1] !== name) continue;
    let value = match[2].trim();
    const quote = value[0];
    if ((quote === '"' || quote === "'") && value.endsWith(quote) && value.length >= 2) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, "");
    }
    return value || undefined;
  }
  return undefined;
}

/**
 * Find the Mistral key Vibe would use: the process environment first, then `<vibeHome>/.env`.
 * Returns undefined when there is none. Read-only; never logs or returns more than it must.
 */
export async function resolveApiKey(home: string, env: NodeJS.ProcessEnv = process.env): Promise<ResolvedKey | undefined> {
  const fromEnv = env[API_KEY_ENV]?.trim();
  if (fromEnv) return { apiKey: fromEnv, source: "env" };
  let text: string;
  try {
    text = await readFile(join(home, ".env"), "utf8");
  } catch {
    return undefined;
  }
  const fromFile = parseEnvValue(text, API_KEY_ENV)?.trim();
  return fromFile ? { apiKey: fromFile, source: "file" } : undefined;
}
