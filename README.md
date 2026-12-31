# Hair Studio

**Self-hosted AI haircut try-on for your phone. Skip the recurring haircut app subscriptions.**

[![Node >= 24](https://img.shields.io/badge/Node-%3E%3D24-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![Zero npm dependencies](https://img.shields.io/badge/npm%20dependencies-0-1E7E28)](#why-hair-studio)
[![Docker Ready](https://img.shields.io/badge/Docker-ready-2496ED?logo=docker&logoColor=white)](#run-with-docker)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Try realistic haircuts on your own selfies without paying weekly app fees or handing your photos to a third-party app server. **Hair Studio** runs locally with **zero npm dependencies**, stores your photos and database on your own machine, and sends edit requests directly to Google's Gemini image models (Nano Banana 2 & Pro) on your own API key for about **$0.07 per try-on**.

![Hair Studio before and after showcase: Men's Textured French Crop and Women's French Chin Bob](docs/images/hero-showcase.jpg)

---

## Why Hair Studio

- **Built to keep your real face:** Strict identity-lock prompts instruct the model to preserve facial features, skin texture, ears, expression, lighting, clothing, hairline, and density rather than beautifying your face (results still vary by photo and model).
- **38 curated styles (19 Men's + 19 Women's):** Auto-detects the right catalog from your photo during analysis, with a one-tap switch at any time.
- **AI face-shape consultation:** Analyzes face shape, hair texture, density, and hairline, then picks 6 tailored cuts (4 flattering upgrades + 2 bold wildcards).
- **Front + side angle matching:** Add an optional side or 3/4 selfie and every cut renders both angles using the finished front view as its guide.
- **Steal a Cut + Quick Tweaks:** Upload any reference photo to copy only the hairstyle onto your head, or refine any render with one-tap chips ("Higher fade", "Add curtain bangs", "2 inches shorter") or your own words.
- **Show the Barber / Show the Stylist card:** Generates editable chair notes (lengths, taper/layering, styling product, and a short script to read out) paired with your front and side renders.
- **Private & zero bloat:** Pure Node 24 + built-in SQLite (`node:sqlite`), zero `npm install`, zero analytics, and built-in rate-limited password auth whenever exposed beyond `localhost`.

![Hair Studio mobile interface: 38-style library, interactive before/after slider, and editable barber card](docs/images/ui-strip.jpg)

---

## Quickstart (30 seconds)

Get a Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey). Gemini image models require billing enabled on the key's project (no free tier for image generation).

### Run directly with Node 24+

```bash
git clone https://github.com/SarrisBuilt/hair-studio.git
cd hair-studio
cp .env.example .env
# Add your GEMINI_API_KEY to .env
npm start
```

Open **http://localhost:3032**. There is no `npm install` and no build step.

### Run with Docker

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

## What It Costs (BYOK)

You pay Google directly under your own API key. Estimates as of **2026-12-27** in USD from [Google's Gemini API pricing](https://ai.google.dev/gemini-api/docs/pricing):

| Action | Model | Estimated Cost |
|---|---|---|
| Standard try-on (1K) | `gemini-3.1-flash-image` (Nano Banana 2) | ~$0.067 |
| Pro try-on (1K, max realism) | `gemini-3-pro-image` (Nano Banana Pro) | ~$0.134 |
| Input selfie / reference photo | Included per attached photo | ~$0.001 to $0.002 |
| Face analysis or Barber/Stylist card | `gemini-3.5-flash-lite` | ~$0.003 (under $0.01) |

- A **front + side** try-on generates two images.
- A built-in local monthly spend guard (`MONTHLY_BUDGET_USD=10` by default) reserves estimated cost in SQLite before each call and blocks new requests once reached.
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
- **Direct to Google:** Photos needed for a render or analysis go directly from your server to Google's Gemini API under your own key ([Google AI terms](https://ai.google.dev/gemini-api/terms)). Deleting a cut or photo set removes its files from `./data`.
- **Hardened by default:** Strict `Host` allowlist (DNS-rebinding defense), same-origin CSRF checks, magic-byte upload sniffing, strict CSP, and `scrypt` password auth with brute-force rate limiting (8 tries / 15 min per IP, 60 / hour globally).
- Only upload photos of people who consent.

---

## Configuration (`.env`)

Real environment variables always override `.env`. Values are single-line; wrap any that contain spaces, `#`, or `$` in single quotes (a value in single quotes cannot contain a single quote or end with a backslash). Restart Hair Studio after a change (in Docker, `docker compose up -d --force-recreate`).

| Variable | Default | Description |
|---|---|---|
| `GEMINI_API_KEY` | *(empty)* | Your Google AI Studio API key. App boots with a setup banner if unset. |
| `HOST`, `PORT` | `127.0.0.1`, `3032` | Bind address and port. |
| `ALLOWED_HOSTS` | *(empty)* | Comma-separated hostnames/IPs allowed in `Host` headers (required with `HOST=0.0.0.0`). |
| `APP_PASSWORD` | *(empty)* | Minimum 8 characters. Required by default whenever reachable off-machine (unless `ALLOW_UNAUTHENTICATED_LAN=1`). |
| `ALLOW_UNAUTHENTICATED_LAN` | `0` | Set to `1` to explicitly skip password auth on LAN (not recommended). |
| `TRUST_PROXY` | `0` | Set to `1` behind a local loopback HTTPS reverse proxy. |
| `TEXT_MODEL` | `gemini-3.5-flash-lite` | Vision/JSON model for face analysis and Barber/Stylist cards. |
| `IMAGE_MODEL`, `IMAGE_MODEL_PRO` | `gemini-3.1-flash-image`, `gemini-3-pro-image` | Standard and Pro try-on image models. |
| `MONTHLY_BUDGET_USD` | `10` | Local estimated monthly spend cap (`0` disables). |
| `DATA_DIR` | `./data` | Storage folder for SQLite DB and images. |

---

## Development & Tests

```bash
npm test
```

Runs the full test suite on Node's built-in runner with mocked Gemini responses (no API key, no network, $0 cost).

- `src/styles.mjs` holds all 38 Men's & Women's cuts and inline SVG icons.
- `src/prompts.mjs` holds every prompt and JSON validator.
- `src/pricing.mjs` holds the dated model price table.

## License

[MIT](LICENSE). Not affiliated with or endorsed by Google.
