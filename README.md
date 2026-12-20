# paseo-plugin-mistral-vibe-usage

A [Paseo](https://paseo.sh) plugin that adds Mistral Vibe Code and API budget usage to Paseo's Usage list.

See [OVERVIEW.md](OVERVIEW.md) for what it shows, how it reads the data, and how it handles your key.

## Install

```bash
paseo plugin install github:GigaionLLC/paseo-plugin-mistral-vibe-usage
```

Plugins must be enabled on the daemon (Settings > Plugins).

## Develop

```bash
npm install
npm run typecheck
npm test
paseo plugin install "$PWD"          # install from this folder
paseo plugin reload mistral-vibe-usage
paseo plugin logs mistral-vibe-usage
```

## License

MIT
