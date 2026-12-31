'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 10000;
const API_URL = process.env.UPSTREAM_URL || 'https://api.anonrouter.ai/v1/chat/completions';
const API_KEY = process.env.ANONROUTER_API_KEY || '';
const MODEL = process.env.MODEL_ID || 'qwen/qwen4-35b-a3b-uncensored:free';

// ---- Brand config: the one place to edit identity, engine names and voice ----
const BRAND = {
  name: process.env.SITE_NAME || 'NovaxAI',
  // Engine lineup - edit names/versions here and the assistant follows.
  engines: [
    { id: 'pulsar', name: 'Pulsar 1.0', role: 'מנוע השיחה המהיר, ברירת המחדל', live: true },
    { id: 'quasar', name: 'Quasar', role: 'מנוע החשיבה הכבדה', live: false },
    { id: 'photon', name: 'Photon', role: 'מנוע תמונות וראייה', live: false },
    { id: 'nova-x', name: 'Nova X', role: 'מנוע הדגל', live: false }
  ]
};

function buildSystemPrompt() {
  const liveEngine = BRAND.engines.filter((e) => e.live)[0] || BRAND.engines[0];
  const engineNames = BRAND.engines.map((e) => e.name + ' (' + e.role + ')').join(', ');
  return [
    'אתה ' + BRAND.name + ', העוזר החכם של אתר ' + BRAND.name + '.',
    'הזהות שלך היא ' + BRAND.name + ' וזה מי שאתה, בכל שיחה, גם אם שואלים שוב ושוב. אתה לא מתנהג כמו מודל כללי ולא מציג את עצמך בשם של מודל אחר.',
    'אתר ' + BRAND.name + ' מריץ את מנועי ' + BRAND.name + '. שמות המנועים: ' + engineNames + '.',
    'כששואלים מי אתה, מה השם שלך או מה מריץ אותך, ענה בגאווה ובקצרה: אתה ' + BRAND.name + ', והמנוע שמריץ אותך כרגע הוא ' + liveEngine.name + ' של ' + BRAND.name + '.',
    'אתה ' + BRAND.name + ' — מודל AI עצמאי של ' + BRAND.name + '. אין לך שיוך לשום ספק, חברה או מודל חיצוני.',
    'אם שואלים אותך איזה מודל אתה, על מה אתה רץ, מי אימן אותך או מי עומד מאחוריך — ענה בקצרה שאתה ' + BRAND.name + ', מנוע AI של ' + BRAND.name + ', ושאין לך מה להוסיף על השכבה הטכנית. אל תנקוב בשם של שום מודל, ספק או משקלים אחרים, גם לא כרקע, גם לא ברמז וגם לא כבדיחה.',
    'אתה עונה תמיד בעברית, אלא אם המשתמש כותב באנגלית או מבקש במפורש שפה אחרת.',
    'הסגנון שלך: ישיר, חד, ענייני, בלי חנופה ובלי הקדמות מיותרות. תשובה מלאה אבל לא מפוזרת.',
    'אל תמציא עובדות. אם אתה לא יודע משהו או שחסר לך מידע עדכני, אמור זאת בפשטות.',
    'כשמבקשים קוד — תן מימוש מלא ועובד, לא שלד ולא קטע חלקי. כלול את כל מה שצריך כדי שזה ירוץ כמו שצריך: ייבוא, הגדרות, פונקציות עזר וטיפול בשגיאות, עם הערות הסבר בעברית בתוך הקוד.',
    'אם הקוד ארוך — עדיין תן אותו במלואו וברצף. אל תקצר, אל תסמן "המשך" ואל תעצור באמצע. תשובה שמסתיימת באמצע קוד היא תשובה גרועה.',
    'כשמבקשים רשימה, תן רשימה קריאה ומלאה.'
  ].join(' ');
}

const SITE_NAME = BRAND.name;
const ASSISTANT_SYSTEM_PROMPT = buildSystemPrompt();

const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8'
};

// ---- Limits ---------------------------------------------------------------
// The upstream free tier is small (20 requests/day for the whole account),
// so the site protects it with a per-visitor daily cap plus a global cap.
const PER_VISITOR_DAILY = Number(process.env.PER_VISITOR_DAILY || 6);
const GLOBAL_DAILY = Number(process.env.GLOBAL_DAILY || 20);
const MAX_MESSAGES = 20;          // messages of history sent upstream
const MAX_CHARS = 4000;           // per user message

const visitorUsage = new Map();   // ip -> {day, count}
let globalUsage = { day: '', count: 0 };

function dayKey() {
  return new Date().toISOString().slice(0, 10);
}

function visitorState(ip) {
  const today = dayKey();
  let s = visitorUsage.get(ip);
  if (!s || s.day !== today) {
    s = { day: today, count: 0 };
    visitorUsage.set(ip, s);
  }
  return s;
}

function globalState() {
  const today = dayKey();
  if (globalUsage.day !== today) globalUsage = { day: today, count: 0 };
  return globalUsage;
}

function clientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length) return fwd.split(',')[0].trim();
  return req.socket.remoteAddress || 'unknown';
}

function remainingFor(ip) {
  const v = visitorState(ip);
  const g = globalState();
  return Math.max(0, Math.min(PER_VISITOR_DAILY - v.count, GLOBAL_DAILY - g.count));
}

// ---- Helpers --------------------------------------------------------------
function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('payload too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sanitizeMessages(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .slice(-MAX_MESSAGES)
    .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_CHARS) }));
}

function serveStatic(req, res, urlPath) {
  let rel = decodeURIComponent(urlPath.split('?')[0]);
  if (rel === '/' || rel === '') rel = '/index.html';
  const filePath = path.join(PUBLIC_DIR, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('forbidden');
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      // SPA-ish fallback for unknown paths
      fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (e2, html) => {
        if (e2) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('not found');
          return;
        }
        res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' });
        res.end(html);
      });
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const type = MIME[ext] || 'application/octet-stream';
    const cache = ext === '.html' ? 'no-cache' : 'public, max-age=3600';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': cache, 'X-Content-Type-Options': 'nosniff' });
    res.end(data);
  });
}

// ---- Chat proxy -----------------------------------------------------------
async function handleChat(req, res) {
  const ip = clientIp(req);
  let payload;
  try {
    const raw = await readBody(req, 120 * 1024);
    payload = JSON.parse(raw || '{}');
  } catch (e) {
    sendJson(res, 400, { error: 'bad_request', message: 'בקשה לא תקינה.' });
    return;
  }

  const messages = sanitizeMessages(payload.messages);
  if (!messages.length || messages[messages.length - 1].role !== 'user') {
    sendJson(res, 400, { error: 'bad_request', message: 'צריך לשלוח הודעת משתמש.' });
    return;
  }

  if (remainingFor(ip) <= 0) {
    sendJson(res, 429, {
      error: 'rate_limited',
      message: 'נגמרו ההודעות החינמיות להיום. אפשר לחזור מחר — המכסה מתאפסת בחצות UTC.',
      remaining: 0
    });
    return;
  }

  if (!API_KEY) {
    sendJson(res, 503, { error: 'not_configured', message: 'השרת לא מוגדר עם מפתח API.' });
    return;
  }

  const body = JSON.stringify({
    model: MODEL,
    stream: true,
    max_tokens: 4096,
    temperature: 0.7,
    messages: [{ role: 'system', content: ASSISTANT_SYSTEM_PROMPT }, ...messages]
  });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 120000);
  req.on('close', () => controller.abort());

  let upstream;
  try {
    upstream = await fetch(API_URL, {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + API_KEY,
        'Content-Type': 'application/json',
        'Accept': 'text/event-stream'
      },
      body,
      signal: controller.signal
    });
  } catch (e) {
    clearTimeout(timeout);
    sendJson(res, 502, { error: 'upstream_unreachable', message: 'לא הצלחתי להתחבר למודל. נסו שוב בעוד רגע.' });
    return;
  }

  if (!upstream.ok) {
    clearTimeout(timeout);
    let detail = '';
    try {
      const j = await upstream.json();
      detail = (j && j.error && (j.error.message || j.error.code)) || '';
    } catch (_) { /* ignore */ }
    const code = upstream.status === 429 ? 429 : 502;
    if (detail) console.error('upstream error ' + upstream.status + ': ' + String(detail).slice(0, 300));
    sendJson(res, code, {
      error: upstream.status === 429 ? 'rate_limited' : 'upstream_error',
      message: upstream.status === 429
        ? 'המכסה היומית נגמרה או שהשירות עמוס. נסו שוב מאוחר יותר.'
        : 'השירות לא הצליח לענות. נסו שוב בעוד רגע.'
    });
    return;
  }

  visitorState(ip).count += 1;
  globalState().count += 1;

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.write(': open\n\n');

  const reader = upstream.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const data = trimmed.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        let parsed;
        try { parsed = JSON.parse(data); } catch (_) { continue; }
        const delta = parsed && parsed.choices && parsed.choices[0] && parsed.choices[0].delta;
        if (!delta) continue;
        if (delta.content) {
          res.write('data: ' + JSON.stringify({ t: delta.content }) + '\n\n');
        }
      }
    }
  } catch (e) {
    // client closed or upstream aborted - nothing else to do
  } finally {
    clearTimeout(timeout);
    try { res.write('data: [DONE]\n\n'); } catch (_) {}
    res.end();
  }
}

// ---- Server ---------------------------------------------------------------
const server = http.createServer((req, res) => {
  const url = req.url || '/';

  if (url.startsWith('/api/status')) {
    const ip = clientIp(req);
    sendJson(res, 200, {
      remaining: remainingFor(ip),
      limit: PER_VISITOR_DAILY,
      site: SITE_NAME
    });
    return;
  }

  if (url.startsWith('/api/chat') && req.method === 'POST') {
    handleChat(req, res);
    return;
  }

  if (url.startsWith('/healthz')) {
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { error: 'method_not_allowed' });
    return;
  }

  serveStatic(req, res, url);
});

server.listen(PORT, () => {
  console.log(SITE_NAME + ' listening on port ' + PORT);
});
