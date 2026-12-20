# Mistral Vibe usage for Paseo

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Paseo](https://img.shields.io/badge/Paseo-%E2%89%A5%200.21.6-informational)
![Runtime](https://img.shields.io/badge/runtime-server--only-lightgrey)

A [Paseo](https://paseo.sh) plugin that adds **Mistral Vibe** to Paseo's **Usage** list, beside the built-in Claude and Codex meters. It shows how much of your monthly **Vibe Code** allowance and your **API** allowance you have used, the dollars left, and when each one resets.

<p align="center">
  <img src="assets/usage-panel.png" alt="The Mistral Vibe card in Paseo's Usage list: Vibe Code (monthly) 99% used, API (monthly) 64% used, Vibe Code spend $297.35 of $300.00, API spend $19.13 of $30.00, plan Individual, Vibe pay-as-you-go Off, Check privacy settings link" width="720">
  <br><sub>Screenshot of the plugin running in the Paseo app, 2026-12-20 (v0.1.1).</sub>
</p>

## Why

Mistral Vibe's own app shows a "percent of your plan used" meter, and Paseo shows usage for other subscription providers, but Paseo had no meter for Mistral Vibe. When the Vibe Code allowance runs out, Vibe agents stop until the monthly reset, unless pay-as-you-go is on. This plugin makes that visible where you run your agents.

## What it shows

| Item | In the screenshot | Source field |
|---|---|---|
| **Vibe Code (monthly)**: used and remaining percent, reset time | 99% used, resets in 11d 3h | `vibe_budget.windows[]` |
| **API (monthly)**: used and remaining percent, reset time | 64% used | `api_budget.windows[]` |
| **Spend**: dollars used and the limit, per allowance | $297.35 / $300.00 | `amount`, `used`, `currency` |
| **Plan** | Individual | `/billing/subscription` `plan_name` |
| **Vibe pay-as-you-go** | Off | `vibe_payg_enabled` |
| **Check privacy settings** | link to `chat.mistral.ai/work?profile_dialog=privacy` | fixed link: Mistral has no API for the training setting |

Reset times show in your local time zone; Mistral resets both allowances at 00:00 UTC on the 1st of each month. An organization whose Vibe and API allowances are merged shows one **Vibe + API** meter instead. Bar colours follow Paseo's own thresholds for how much is used.

The same report is available on the command line (other usage sources left out):

```text
$ paseo usage --refresh
SOURCE          ACCOUNT                      STATUS     USAGE
Mistral Vibe    Mistral                      available  Vibe Code (monthly): 98.9% used, 1.1% remaining
                                                        API (monthly): 63.1% used, 36.9% remaining
                                                        Vibe Code spend: 296.68 used, 3.32 remaining, 300 limit (usd)
                                                        API spend: 18.93 used, 11.07 remaining, 30 limit (usd)
                                                        Last successful: 2026-12-20T19:54:52.481Z
```

## How it works

```mermaid
flowchart LR
    A["Paseo app<br/>Usage list"] -->|lists usage| B["Paseo daemon"]
    B -->|discover / fetch| C["mistral-vibe-usage<br/>(server plugin)"]
    C -->|reads key| D["MISTRAL_API_KEY<br/>env or ~/.vibe/.env"]
    C -->|"GET /v1/billing/budget<br/>GET /v1/billing/subscription"| E["api.mistral.ai"]
```

The plugin registers a Paseo **usage source**. It calls the same two public billing endpoints that Vibe's own account footer uses, with the API key Vibe already has:

1. `MISTRAL_API_KEY` from the daemon's environment, if set.
2. Otherwise `MISTRAL_API_KEY` from `$VIBE_HOME/.env` (by default `~/.vibe/.env`), which `vibe --setup` writes.

Results are cached for 10 minutes. Selecting **Refresh** in Paseo, or running `paseo usage --refresh`, reads them again.

## Install

You need Paseo **0.21.6 or later**, plugins enabled on the daemon (Settings > Plugins > Enable plugins), and Mistral Vibe logged in on the daemon machine.

```bash
paseo plugin install github:GigaionLLC/paseo-plugin-mistral-vibe-usage
paseo plugin ls          # mistral-vibe-usage should be "running"
paseo usage --refresh    # shows a "Mistral Vibe" row
```

To update to the latest commit:

```bash
paseo plugin update mistral-vibe-usage
```

## Security and privacy

- **Your key never leaves the daemon except to Mistral.** It is sent only to `https://api.mistral.ai`, as a bearer token, over HTTPS, and redirects are refused.
- **Paseo never stores your key.** For each account Paseo keeps only the Vibe home path and a one-way hash of the key, which tells accounts apart. The key is read from disk again on each refresh.
- **Nothing is logged.** Error messages never include the request or its headers.
- **Read-only.** The plugin only makes `GET` requests and never writes Vibe's files.

Paseo plugins are trusted, unsandboxed code on the daemon. Read the source before you install it: it is three small files in [`index.server.ts`](index.server.ts) and [`server/`](server/).

## States

| You see | Meaning |
|---|---|
| Available | Usage was read. |
| Rejected (401) | Mistral refused the key. Run `vibe --setup` again. |
| No quota: "cannot read usage" | The key lacks the `see_org_inference_usage` permission. Common for organization member keys. |
| No quota: "does not serve the billing API" | A self-hosted or tenant Mistral platform without billing. |
| No quota: "No MISTRAL_API_KEY found" | Vibe is not logged in on the daemon machine. |
| Error, with a retry time | Mistral rate-limited the read (HTTP 429). Paseo waits until the retry time. |

## Limits

- **One account:** the daemon's Vibe home.
- **Not shown beside each Vibe agent yet.** As of Paseo 0.21.6 the daemon does not ask usage sources about Mistral Vibe sessions, so the meter shows in the Usage list only. Making it show per agent needs a change in Paseo core.
- The billing API is the one Vibe 3.1 uses. If Mistral changes it, the meter shows an error until the plugin is updated.

## Develop

```bash
git clone https://github.com/GigaionLLC/paseo-plugin-mistral-vibe-usage.git
cd paseo-plugin-mistral-vibe-usage
npm install
npm run typecheck
npm test                                   # unit tests, no network and no key needed
paseo plugin install "$PWD"                # run it from this folder
paseo plugin reload mistral-vibe-usage     # after each edit
paseo plugin logs mistral-vibe-usage
```

| Path | What it is |
|---|---|
| `index.server.ts` | Registers the usage source: account discovery and fetch |
| `server/credentials.ts` | Finds the key the way Vibe does (`MISTRAL_API_KEY`, `$VIBE_HOME/.env`) |
| `server/billing.ts` | Calls the billing API and maps it to a Paseo usage report |
| `test/plugin.test.ts` | Mapping, error-state and key-resolution tests with a mocked `fetch` |
| `assets/` | Screenshot of the plugin in the Paseo app |

## License

[MIT](LICENSE) © Gigaion, LLC
