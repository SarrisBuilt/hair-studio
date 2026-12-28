# Hair Studio

Try haircuts on your own selfie, from your phone. Self-hosted, on your own Gemini API key.

- **38 styles**, 19 men's and 19 women's. The analysis works out which catalog fits, and you can switch it at any time.
- **Analyze my face**: face shape, hair profile and six cuts picked for you.
- **Front and side**: add a side photo and every cut comes in both views.
- **Before / after slider** on every picture.
- **Quick changes**: "Higher fade", "Add curtain bangs", or say it in your own words.
- **Steal a cut**: upload a photo of a haircut you like. Only the hair is copied.
- **Barber or stylist card**: lengths, layers and a line to read out, all editable.
- **Your face stays yours**: the prompts lock identity, hairline, density and hair color unless you ask for a change.
- **No npm dependencies.** Node 24 with its built-in SQLite, and nothing to build.

Version 1 makes pictures only. Video is out of scope for v1.

## Quickstart

You need a Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey). The picture models have no free tier, so turn on billing for the key's project.

### With Node 24 or newer

    cp .env.example .env      # then put your key in GEMINI_API_KEY
    npm start

Open http://localhost:3032. There is no `npm install` step.

### With Docker

A container listens to the network, so it always needs a password and the addresses it may be opened at. In `.env`:

    GEMINI_API_KEY=your-key
    APP_PASSWORD=a-long-password
    ALLOWED_HOSTS=localhost:3032

Then:

    mkdir -p data
    docker compose up -d --build

Open http://localhost:3032. The container runs as user 1000. If it says it cannot write to its data folder, run `sudo chown 1000:1000 data`.

## What it costs

You pay Google directly. Estimates as of 2026-12-27, in USD, from [Google's price list](https://ai.google.dev/gemini-api/docs/pricing):

| What | Model | Price |
|---|---|---|
| Standard picture (1K) | `gemini-3.1-flash-image` | about $0.067 |
| Pro picture (1K) | `gemini-3-pro-image` | about $0.134 |
| Each photo sent along with a picture | | about $0.001 to $0.002 |
| Face analysis or barber card | `gemini-3.5-flash-lite` | usually under $0.01 |

A cut with a side view is two pictures. A change makes new pictures too, in the quality of the cut you started from.

`MONTHLY_BUDGET_USD` (10 by default) stops new calls when this app's own estimate reaches it. The estimate errs on the high side:

- The price is reserved before each call. A call that times out or fails without a clear answer keeps its reservation, because Google may still bill it.
- A picture that Google withholds counts in full.
- Months run on UTC.

**It is a local estimate, not a bill.** It does not see other uses of your key, or the small charge for thinking that picture models can add. Google Cloud / AI Studio billing is the authoritative number, so set a spend cap there as well.

## On your phone

By default the server answers on the computer it runs on and nowhere else. It refuses to start in a way other devices can reach until there is a password and a list of allowed addresses. Pick one of these.

**On your home network.** In `.env`, with your computer's own address:

    HOST=192.168.1.50
    APP_PASSWORD=a-long-password
    ALLOWED_HOSTS=192.168.1.50:3032

Then open http://192.168.1.50:3032 on the phone. This is plain HTTP, so the password and photos are readable by others on that network. Use it only on a network you trust.

**Over HTTPS, with a proxy on the same machine** (Tailscale Serve, Caddy, nginx). Keep the server on loopback and let the proxy do HTTPS:

    HOST=127.0.0.1
    TRUST_PROXY=1
    APP_PASSWORD=a-long-password
    ALLOWED_HOSTS=hair.example.com

- Tailscale: `tailscale serve --bg 3032`, with your `name.tailnet.ts.net` address in `ALLOWED_HOSTS`.
- Caddy: `hair.example.com { reverse_proxy 127.0.0.1:3032 }`
- nginx has to pass the headers on: `proxy_set_header Host $host; proxy_set_header X-Forwarded-Proto $scheme; proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;` and `client_max_body_size 40m;`

`TRUST_PROXY` believes only a proxy that connects from this machine's loopback address. A proxy in front of the Docker port does not, so for HTTPS run Hair Studio with Node directly, or give the container `network_mode: host` with `HOST: 127.0.0.1` and no `ports`.

To put it on the home screen, use "Add to Home screen" in the phone's browser menu.

## Privacy

- Photos, renders and the database stay in `./data` on your machine. There is no analytics and no other server.
- To make a picture, analysis or card, the photos it needs go directly to Google's Gemini API under your key. [Google's terms](https://ai.google.dev/gemini-api/terms) apply. On the unpaid tier Google may use what you send to improve its products.
- Deleting a cut or a photo set deletes its files from `./data`.
- Only upload photos of people who are fine with it.

## Settings

All of them live in `.env`. A real environment variable wins over the file.

| Name | Default | What it does |
|---|---|---|
| `GEMINI_API_KEY` | | Your key. Without it the app opens, but makes nothing. |
| `HOST`, `PORT` | `127.0.0.1`, `3032` | Where the server listens. |
| `ALLOWED_HOSTS` | | Addresses the app may be opened at, separated by commas, no wildcards. Any other is refused, which stops DNS rebinding. Required with `HOST=0.0.0.0`. |
| `APP_PASSWORD` | | At least 8 characters. Required when other devices can reach the server. Sign-ins last 30 days or until a restart. |
| `ALLOW_UNAUTHENTICATED_LAN` | `0` | `1` skips the password. Anyone who reaches the address can then see your photos and spend on your key. |
| `TRUST_PROXY` | `0` | `1` when an HTTPS proxy runs on this machine. |
| `TEXT_MODEL` | `gemini-3.5-flash-lite` | Model used for face analysis and barber/stylist cards ($0.30 / $2.50 per 1M tokens). |
| `IMAGE_MODEL`, `IMAGE_MODEL_PRO` | `gemini-3.1-flash-image`, `gemini-3-pro-image` | The Standard and Pro choices. |
| `MONTHLY_BUDGET_USD` | `10` | See "What it costs". `0` turns it off. |
| `DATA_DIR` | `./data` | Where everything is kept. Back up this folder. |

## Development

    npm test

The tests use a stand-in for Gemini: no key, no network, no cost. `src/prompts.mjs` holds every word sent to Gemini, `src/styles.mjs` the catalog and `src/pricing.mjs` the prices.

## License

[MIT](LICENSE). Not affiliated with or endorsed by Google.
