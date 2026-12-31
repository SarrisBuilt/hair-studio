# Hair Studio

**Self-hosted AI haircut try-on for your phone. Skip the recurring haircut app subscriptions.**

[![Node >= 24](https://img.shields.io/badge/Node-%3E%3D24-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![Zero npm dependencies](https://img.shields.io/badge/npm%20dependencies-0-1E7E28)](#why-hair-studio)
[![Docker Ready](https://img.shields.io/badge/Docker-ready-2496ED?logo=docker&logoColor=white)](#run-with-docker)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Try realistic haircuts on your own selfies without paying weekly app fees or handing your photos to a third-party app server. **Hair Studio** runs locally with **zero npm dependencies**, stores your photos and database on your own machine, and sends edit requests directly to Google's Gemini image models (Nano Banana 2 & Pro), either on your own API key for about **$0.07 per try-on** or through the Google subscription you are already signed in to. The face analysis and the barber notes run on **any provider you like**.

![Hair Studio before and after showcase: Men's Textured French Crop and Women's French Chin Bob](docs/images/hero-showcase.jpg)

---

## Why Hair Studio

- **Built to keep your real face:** Strict identity-lock prompts instruct the model to preserve facial features, skin texture, ears, expression, lighting, clothing, hairline, and density rather than beautifying your face (results still vary by photo and model).
- **38 curated styles (19 Men's + 19 Women's):** Auto-detects the right catalog from your photo during analysis, with a one-tap switch at any time.
- **AI face-shape consultation:** Analyzes face shape, hair texture, density, and hairline, then picks 6 tailored cuts (4 flattering upgrades + 2 bold wildcards).
- **Front + side angle matching:** Add an optional side or 3/4 selfie and every cut renders both angles using the finished front view as its guide.
- **Steal a Cut + Quick Tweaks:** Upload any reference photo to copy only the hairstyle onto your head, or refine any render with one-tap chips ("Higher fade", "Add curtain bangs", "2 inches shorter") or your own words.
- **Show the Barber / Show the Stylist card:** Generates editable chair notes (lengths, taper/layering, styling product, and a short script to read out) paired with your front and side renders.
- **Your choice of AI:** Pictures by Gemini API key or a signed-in Antigravity CLI. Analysis and notes on Gemini, OpenAI, Anthropic, any OpenAI-compatible server (Ollama, LM Studio, OpenRouter), or the `agy`, `claude` and `codex` CLIs, with a model picker in the app.
- **Private & zero bloat:** Pure Node 24 + built-in SQLite (`node:sqlite`), zero `npm install`, zero analytics, and built-in rate-limited password auth whenever exposed beyond `localhost`.

![Hair Studio mobile interface: 38-style library, interactive before/after slider, and editable barber card](docs/images/ui-strip.jpg)

---

## Quickstart (30 seconds)

Pick one way to make the pictures:

- **API key:** get a Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey). Gemini image models require billing enabled on the key's project (no free tier for image generation).
- **Subscription:** install Google's Antigravity CLI (`agy`), sign in once, and use the plan you already have. No key needed.

### Run directly with Node 24+

```bash
git clone https://github.com/SarrisBuilt/hair-studio.git
cd hair-studio
cp .env.example .env
# In .env, add GEMINI_API_KEY=your-key or set IMAGE_PROVIDER=agy
npm start
```

Open **http://localhost:3032**. There is no `npm install` and no build step. Either line alone is enough: the analysis and the notes use the same source until you pick [another one](#choose-your-ai).

### Run with Docker

Docker works with API keys only: the subscription CLIs live on your own machine, so run Hair Studio directly with Node to use them.

Because a container binds to the network, Hair Studio requires a password and an explicit host allowlist before starting. Add these to `.env`:

```env
GEMINI_API_KEY=your-key-here
APP_PASSWORD='choose-a-strong-password'
ALLOWED_HOSTS=localhost:3032
```

The single quotes let the password contain spaces, `#`, or `$`; Node and Docker Compose both read exactly what is between them. The password itself cannot contain a single quote or end with a backslash (`\`).

The container runs as non-root user `1000`, which must be able to write to `./data`. For a fresh install, create the folder:

```bash
mkdir -p data && sudo chown 1000:1000 data
```

If you are reusing a `./data` folder that already holds a database and photos, change the files inside it too:

```bash
sudo chown -R 1000:1000 data
```

Then start the container:

```bash
docker compose up -d --build
```

Open **http://localhost:3032**.

**After every change to `.env`,** recreate the container. `docker compose restart` does not reload `.env`:

```bash
docker compose up -d --force-recreate
```

---

## Choose Your AI

Two parts of the app use AI, and each has its own source. A failure in one never moves its work to another provider, and never from a subscription to an API key.

**Pictures** are made by Google's Nano Banana models, which no other provider offers. So there are two sources, both Google:

| Source | Set in `.env` | Billing |
|---|---|---|
| API key | `GEMINI_API_KEY` | Per picture, counted against `MONTHLY_BUDGET_USD` |
| Antigravity CLI | `IMAGE_PROVIDER=agy` | Your subscription's own limits, not tracked here |

**Analysis and barber/stylist notes** run on any of these:

| `TEXT_PROVIDER` | Needs | Default model |
|---|---|---|
| `gemini` | `GEMINI_API_KEY` | `gemini-3.5-flash-lite` |
| `openai` | `OPENAI_API_KEY` | `gpt-6-luna` |
| `anthropic` | `ANTHROPIC_API_KEY` | `claude-sonnet-4-6` |
| `openai-compatible` | `AI_BASE_URL`, `TEXT_MODEL`, optional `AI_API_KEY` | none, it must be a vision model |
| `agy` | Antigravity CLI, signed in | `Gemini Neon (Medium)` |
| `claude` | Claude Code CLI, signed in with a Claude.ai plan | `sonnet` |
| `codex` | Codex CLI, signed in with ChatGPT | `gpt-6-astra` |

Leave `TEXT_PROVIDER` blank to use the one key you filled in, or `agy` when that makes the pictures and there is no key. With more than one key, name the one to use.

**Both at once.** Set `AGY_IMAGE_ENABLED=1` next to `GEMINI_API_KEY` for a Subscription / API key switch on the Try On page, and `TEXT_SUB_PROVIDER=claude` (or `agy`, `codex`) next to an API provider for the same switch on the Photos page. `IMAGE_MODE` and `TEXT_MODE` say which one the app starts with.

**Models.** The Photos page has a model menu for the analysis and the notes; add to it with `TEXT_MODELS`. Try On has Standard and Pro, plus a menu once you list more in `IMAGE_MODELS` or `AGY_IMAGE_MODELS`. Each phone remembers its own choice.

**How the subscription CLIs are kept in check.** They run only when `.env` names them. Before anything is sent, Hair Studio checks that the installed version has every switch it relies on and that the CLI is signed in to a subscription and not to an API key, and hands it no keys at all. If any check fails, nothing is sent. Each job runs in a throwaway folder without your own settings, hooks, MCP servers or rules. For the analysis and the notes every tool is off. For pictures, `agy` may only start its image subagent, read the photos of that job, and draw at most twice. Anything else ends the job on the spot. `agy` keeps its own copy of what it draws under `~/.gemini/antigravity-cli/brain/`, which deleting a cut here does not remove.

- **`agy`** must be on a plan Hair Studio knows to be a subscription, must report its Gemini limits, and must not have a `modelProvider` in its `settings.json`. `AGY_QUOTA_RESERVE=0` lets it use the last of those limits; the limits must still be readable.
- **`codex`** gets a private copy of the ChatGPT sign-in in `auth.json` (from `CODEX_HOME`, or `~/.codex`) for each job, so your own `AGENTS.md` and settings stay out of it. The file must be a regular file that only you can read (`chmod 600`), not a link. A sign-in kept only in the system keyring is not supported. When the session has run out, or could run out during a job, use `codex` once or run `codex login` again.
- **`claude`** must be signed in with a Claude.ai plan.

If a source or model you picked on a phone is removed from `.env` later, that phone is told so and has to pick again. It is never moved to another way of paying by itself.

---

## What It Costs

On a subscription, Hair Studio tracks no cost: your plan's own limits and terms apply. With an API key you pay the provider directly. Estimates as of **2026-12-27** in USD from [Google's Gemini API pricing](https://ai.google.dev/gemini-api/docs/pricing):

| Action | Model | Estimated Cost |
|---|---|---|
| Standard try-on (1K) | `gemini-3.1-flash-image` (Nano Banana 2) | ~$0.067 |
| Pro try-on (1K, max realism) | `gemini-3-pro-image` (Nano Banana Pro) | ~$0.134 |
| Input selfie / reference photo | Included per attached photo | ~$0.001 to $0.002 |
| Face analysis or Barber/Stylist card (Gemini) | `gemini-3.5-flash-lite` | ~$0.003 (under $0.01) |

- A **front + side** try-on generates two images.
- A built-in local monthly spend guard (`MONTHLY_BUDGET_USD=10` by default) reserves estimated cost in SQLite before each API call, whichever provider it goes to, and blocks new ones once reached. Subscription jobs are not counted.
- **Note:** `MONTHLY_BUDGET_USD` is a conservative local estimate, not an authoritative bill (it cannot see other uses of your key or optional image-model thinking charges). Always set a billing cap in Google Cloud / AI Studio as well.

*(Version 1 is image-only; video clips are out of scope for v1.)*

---

## Using It on Your Phone

By default, Hair Studio listens only on `127.0.0.1` (no password needed locally). Whenever it is reachable off-machine, it requires `APP_PASSWORD` by default (unless `ALLOW_UNAUTHENTICATED_LAN=1` is explicitly set). Wildcard bindings (`0.0.0.0` or `::`) also require an explicit `ALLOWED_HOSTS` list; binding to a specific LAN IP automatically allows that `IP:PORT`.

### Option 1: Trusted home Wi-Fi (fastest)

Set your computer's LAN IP in `.env`:

```env
HOST=192.168.1.50
APP_PASSWORD='choose-a-strong-password'
ALLOWED_HOSTS=192.168.1.50:3032
```

Open **http://192.168.1.50:3032** on your phone. Native mobile camera capture works directly over HTTP. Because traffic is plain HTTP, only use this on a trusted private network.

### Option 2: Private HTTPS via Tailscale Serve, Caddy, or nginx (recommended)

Keep Hair Studio bound to loopback and let a reverse proxy on the same machine terminate HTTPS:

```env
HOST=127.0.0.1
TRUST_PROXY=1
APP_PASSWORD='choose-a-strong-password'
ALLOWED_HOSTS=hair.example.com
```

- **Tailscale Serve:** `tailscale serve --bg 3032` (put your `name.tailnet.ts.net` hostname in `ALLOWED_HOSTS`)
- **Caddy:** `hair.example.com { reverse_proxy 127.0.0.1:3032 }`
- **nginx:** forward `Host`, `X-Forwarded-Proto`, and `X-Forwarded-For`, and set `client_max_body_size 40m;`

`TRUST_PROXY` only trusts proxies connecting from loopback (`127.0.0.1` / `::1`). For HTTPS behind a local proxy, run Hair Studio directly with Node (the bundled `docker-compose.yml` sets `HOST=0.0.0.0` over a bridge port, so Docker behind a local proxy requires switching Compose to `network_mode: host`, overriding `HOST: 127.0.0.1` in `environment`, and removing `ports`).

**Install like a native app:** Open the page on your phone and tap **Add to Home screen** in your browser menu.

---

## Privacy & Security

- **Local app storage:** Selfies, renders, and `hair.db` stay in `./data` on your own machine with zero analytics or intermediate servers. Private media is served with `Cache-Control: no-store`.
- **Direct to your provider:** Photos needed for a render go directly from your server to Google, by API or through your signed-in `agy` ([Google AI terms](https://ai.google.dev/gemini-api/terms)). Photos for an analysis or notes go only to the provider you chose for them. Deleting a cut or photo set removes its files from `./data`.
- **Hardened by default:** Strict `Host` allowlist (DNS-rebinding defense), same-origin CSRF checks, magic-byte upload sniffing, strict CSP, and `scrypt` password auth with brute-force rate limiting (8 tries / 15 min per IP, 60 / hour globally).
- Only upload photos of people who consent.

---

## Configuration (`.env`)

Real environment variables always override `.env`. Values are single-line; wrap any that contain spaces, `#`, or `$` in single quotes (a value in single quotes cannot contain a single quote or end with a backslash). Restart Hair Studio after a change (in Docker, `docker compose up -d --force-recreate`).

| Variable | Default | Description |
|---|---|---|
| `GEMINI_API_KEY` | *(empty)* | Your Google AI Studio API key. The app boots with a setup banner while neither this nor a CLI is set up. |
| `IMAGE_PROVIDER` | *(auto)* | `gemini` or `agy`. |
| `AGY_IMAGE_ENABLED`, `IMAGE_MODE` | `0`, *(auto)* | Offer `agy` next to the key, and which to start with: `api` or `subscription`. |
| `IMAGE_MODEL`, `IMAGE_MODEL_PRO`, `IMAGE_MODELS` | `gemini-3.1-flash-image`, `gemini-3-pro-image`, *(empty)* | Standard and Pro try-on models with a key, and extra ones for the menu. |
| `AGY_IMAGE_MODEL`, `AGY_IMAGE_MODEL_PRO`, `AGY_IMAGE_MODELS` | `Gemini Helium (Low)`, `Gemini Neon (Medium)`, *(empty)* | The same for `agy`. |
| `TEXT_PROVIDER` | *(auto)* | Who does the analysis and the notes. See [Choose Your AI](#choose-your-ai). |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` | *(empty)* | Keys for those providers. |
| `AI_BASE_URL`, `AI_API_KEY` | *(empty)* | Address and optional key of an OpenAI-compatible server. |
| `AI_OUTPUT_MODE`, `AI_COST_PER_CALL_USD` | `auto`, *(high estimate)* | How to ask that server for JSON, and what one request costs (`0` for a free local model). |
| `TEXT_MODEL`, `TEXT_MODELS` | *(provider's default)* | The model for the analysis and the notes, and extra ones for the menu. |
| `TEXT_SUB_PROVIDER`, `TEXT_SUB_MODEL`, `TEXT_SUB_MODELS`, `TEXT_MODE` | *(empty)* | A subscription CLI next to an API provider, its models, and which to start with. |
| `AI_PROVIDER`, `AI_MODEL`, `AI_MODELS`, `AI_MODE`, `AI_SUB_*` | *(empty)* | Used for each `TEXT_` setting left blank. |
| `AGY_BIN`, `CLAUDE_BIN`, `CODEX_BIN` | *(from `PATH`)* | Program name or full path. |
| `AGY_QUOTA_RESERVE`, `AGY_REQUIRE_TIER` | `0.03`, *(any plan)* | Stop when this share of the `agy` limit is left, and insist on a plan by part of its id. |
| `HOST`, `PORT` | `127.0.0.1`, `3032` | Bind address and port. |
| `ALLOWED_HOSTS` | *(empty)* | Comma-separated hostnames/IPs allowed in `Host` headers (required with `HOST=0.0.0.0`). |
| `APP_PASSWORD` | *(empty)* | Minimum 8 characters. Required by default whenever reachable off-machine (unless `ALLOW_UNAUTHENTICATED_LAN=1`). |
| `ALLOW_UNAUTHENTICATED_LAN` | `0` | Set to `1` to explicitly skip password auth on LAN (not recommended). |
| `TRUST_PROXY` | `0` | Set to `1` behind a local loopback HTTPS reverse proxy. |
| `MONTHLY_BUDGET_USD` | `10` | Local estimated monthly spend cap for API calls (`0` disables). |
| `DATA_DIR` | `./data` | Storage folder for SQLite DB and images. |

---

## Development & Tests

```bash
npm test
```

Runs the full test suite on Node's built-in runner with stand-ins for every API and CLI (no API key, no sign-in, no network, $0 cost).

- `src/styles.mjs` holds all 38 Men's & Women's cuts and inline SVG icons.
- `src/prompts.mjs` holds every prompt and JSON validator.
- `src/ai-config.mjs` reads the AI settings, `src/ai.mjs` sends each job where it belongs.
- `src/policy.mjs` is the rule book for what an `agy` job may do.
- `src/pricing.mjs` holds the dated model price table.

## License

[MIT](LICENSE). Not affiliated with or endorsed by Google, OpenAI or Anthropic.
