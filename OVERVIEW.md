# Mistral Vibe usage

Adds Mistral Vibe to Paseo's Usage list, next to the built-in Claude and Codex meters. It shows how much of your monthly Mistral Vibe Code allowance and your API allowance you have used, when each resets, and the dollars left.

## How it works

The plugin reads the same public billing API that Vibe's own account footer reads:

- `GET https://api.mistral.ai/v1/billing/budget` for the used percentage, amount and reset time of each allowance.
- `GET https://api.mistral.ai/v1/billing/subscription` for the plan name and whether Vibe pay-as-you-go is on.

It uses the Mistral API key that Vibe already uses: `MISTRAL_API_KEY` from the daemon's environment, or from `$VIBE_HOME/.env` (by default `~/.vibe/.env`). It runs only on the daemon.

## Setup

- Log in to Mistral Vibe on the daemon machine (`vibe --setup`), so that `~/.vibe/.env` holds `MISTRAL_API_KEY`.
- Requires Paseo 0.21.6 or later.

## What it shows

- **Vibe Code (monthly)** and **API (monthly)** used percentages, with reset times. An organization whose allowances are merged shows one **Vibe + API** meter.
- Dollar spend and the remainder for each allowance, when Mistral reports it in USD.
- The plan name and whether Vibe pay-as-you-go is on.
- A "Check privacy settings" row with the link to Mistral's privacy settings, where you can turn off the use of your data to improve Mistral's models. Mistral has no API that reports this setting, so the plugin cannot show whether it is on or off.

## Data and permissions

- The key is read from disk on each refresh and sent only to `api.mistral.ai`, as a bearer token. Redirects are refused. The key is never stored by Paseo, logged or shown: Paseo keeps only the Vibe home path and a hash of the key to tell accounts apart.
- Usage is refreshed at most every 10 minutes, plus whenever you select Refresh.
- A key without the `see_org_inference_usage` permission, or a self-hosted Mistral platform without the billing API, shows as unavailable instead of failing.

## Limits

- One account: the Vibe home of the daemon (`$VIBE_HOME`, by default `~/.vibe`).
- The meter shows in the Usage list, not yet beside each Mistral Vibe agent: as of Paseo 0.21.6 the daemon does not ask usage sources about Mistral Vibe sessions.
- The billing API is the one Vibe 3.1 uses. If Mistral changes it, the meter shows an error until the plugin is updated.
