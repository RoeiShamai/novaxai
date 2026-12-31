# NovaxAI

A clean, black-and-white AI chat site. Hebrew-first, streaming answers, one small Node server in front of NovaxAI's engines.

## What it is

- `public/` - the site: one full-page chat app, no build step, no framework.
  - `index.html` - the app shell: top bar, conversation, composer, side menu.
  - `main.css` - all styles, dark and light.
  - `main.js` - chat logic: streaming, stop, copy, local chat history, theme.
- `server.js` - zero-dependency Node server: serves the site, proxies chat to the engine, keeps credentials server-side, applies per-visitor and global daily caps.
- Branding (name, engine names, identity prompt) lives in one `BRAND` block at the top of `server.js`. Editing that block changes what the assistant says about itself.

## Configuration

All configuration is read from environment variables set in the hosting dashboard; the full list with defaults is at the top of `server.js`. Nothing sensitive lives in this repo.

## Run

```bash
npm start   # listens on $PORT or 10000
```

## Notes

- Chat history is kept in the visitor's browser only; the server stores no conversations.
- Daily message caps protect the engine quota; the site shows a Hebrew message when a cap is reached.
