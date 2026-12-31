# NovaxAI

A clean, black-and-white AI chat site. Hebrew-first, streaming answers, one small Node server in front of a free OpenAI-compatible API.

## What it is

- `public/` - the site: one page, no build step, no framework.
- `server.js` - zero-dependency Node server: serves the site, proxies chat to the model, keeps the API key server-side, applies per-visitor and global daily caps.
- Branding (name, engine names, identity prompt) lives in one `BRAND` block at the top of `server.js`.

## The model

The site talks to `qwen/qwen4-35b-a3b-uncensored:free` on an OpenAI-compatible endpoint. The model itself is Qwen4 35B A3B Uncensored - open weights, Apache 2.0 - so anyone can download it and run it locally; the site uses a hosted free tier instead.

## Environment

| Variable | Purpose |
| --- | --- |
| `ANONROUTER_API_KEY` | API key for the upstream endpoint (required) |
| `UPSTREAM_URL` | Override the chat completions URL |
| `MODEL_ID` | Override the model id |
| `SITE_NAME` | Override the displayed name |
| `PER_VISITOR_DAILY` / `GLOBAL_DAILY` | Daily message caps (defaults 6 / 20) |

## Run

```bash
npm start          # listens on $PORT or 10000
```

Free-tier upstream limits are small, so the server keeps a per-visitor daily cap and a global cap and returns a friendly Hebrew message when either is exhausted.
