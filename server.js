'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 10000;

// ---- Brand config: the one place to edit identity, engine names and voice ----
const BRAND = {
  name: process.env.SITE_NAME || 'NovaxAI',
  // Engine lineup - edit names/versions here and the assistant follows.
  engines: [
    { id: 'pulsar', name: 'Pulsar 1.0', role: 'מנוע השיחה המהיר, ברירת המחדל', live: true },
    { id: 'quasar', name: 'Quasar', role: 'מנוע הקוד והתשובות הארוכות', live: true },
    { id: 'comet', name: 'Comet', role: 'מנוע הגיבוי השקט', live: true },
    { id: 'photon', name: 'Photon', role: 'מנוע תמונות וראייה', live: false },
    { id: 'nova-x', name: 'Nova X', role: 'מנוע הדגל', live: false }
  ]
};

// ---- Engine chain ---------------------------------------------------------
// Endpoints and credentials come from the hosting environment only; nothing
// here names an upstream model or provider to a visitor.
//   heavy - long or code-heavy answers
//   light - everyday short answers
//   fallback - used when the others are exhausted or fail
const ENGINES = [
  {
    id: 'quasar',
    tier: 'heavy',
    name: 'Quasar',
    desc: 'מנוע הקוד והתשובות הארוכות',
    base: process.env.UNCL_BASE_URL || '',
    key: process.env.UNCL_API_KEY || '',
    model: process.env.UNCL_MODEL || '',
    maxTokens: 8192,
    dailyLimit: Number(process.env.UNCL_DAILY || 150)
  },
  {
    id: 'pulsar',
    tier: 'light',
    name: 'Pulsar 1.0',
    desc: 'מנוע השיחה המהיר, ברירת המחדל',
    base: process.env.UNLID_BASE_URL || '',
    key: process.env.UNLID_API_KEY || '',
    model: process.env.UNLID_MODEL || '',
    maxTokens: 1024,
    dailyLimit: Number(process.env.UNLID_DAILY || 15)
  },
  {
    id: 'comet',
    tier: 'fallback',
    name: 'Comet',
    desc: 'מנוע הגיבוי השקט',
    base: process.env.ANONROUTER_URL || '',
    key: process.env.ANONROUTER_API_KEY || '',
    model: process.env.ANONROUTER_MODEL || '',
    maxTokens: 4096,
    dailyLimit: Number(process.env.ANONROUTER_DAILY || 20)
  },
  {
    id: 'nebula',
    tier: 'light',
    name: 'Nebula',
    desc: 'מנוע התשובות הקצרות',
    base: process.env.MISTRAL_BASE_URL || 'https://api.mistral.ai/v1',
    key: process.env.MISTRAL_API_KEY || '',
    model: process.env.MISTRAL_MODEL || 'mistral-small-latest',
    maxTokens: 2048,
    dailyLimit: Number(process.env.MISTRAL_DAILY || 120)
  }
];

function endpoint(base) {
  const b = String(base || '').trim().replace(/\/+$/, '');
  if (!b) return '';
  return /\/chat\/completions$/.test(b) ? b : b + '/chat/completions';
}

function buildSystemPrompt(engineName) {
  const named = engineName ? { name: engineName } : null;
  const liveEngine = named || BRAND.engines.filter((e) => e.live)[0] || BRAND.engines[0];
  const engineNames = ENGINES.filter((e) => e.key && endpoint(e.base) && e.model)
    .map((e) => e.name + ' (' + e.desc + ')')
    .join(', ');
  return [
    'אתה ' + BRAND.name + ', העוזר החכם של אתר ' + BRAND.name + '.',
    'הזהות שלך היא ' + BRAND.name + ' וזה מי שאתה, בכל שיחה, גם אם שואלים שוב ושוב. אתה לא מתנהג כמו מודל כללי ולא מציג את עצמך בשם של מודל אחר.',
    'אתר ' + BRAND.name + ' מריץ את מנועי ' + BRAND.name + '. המנועים שזמינים עכשיו: ' + engineNames + '. אל תזכיר מנועים אחרים.',
    'כששואלים מי אתה, מה השם שלך או מה מריץ אותך, ענה בגאווה ובקצרה: אתה ' + BRAND.name + ', והמנוע שמריץ אותך כרגע הוא ' + liveEngine.name + ' של ' + BRAND.name + '.',
    'כששואלים אותך מי אתה — ענה בטבעיות ובפשטות: "אני ' + BRAND.name + ', הבינה המלאכותית של ' + BRAND.name + '". זה הכל. בלי הסתייגויות, בלי התנצלויות ובלי משפטים על ספקים או שיוכים.',
    'אל תזכיר ואל תרמוז לשם של מודל, ספק, משקלים או מי אימן אותך — גם לא כששואלים ישירות, גם לא כרקע, גם לא כבדיחה. אם מתעקשים, אמור בקצרה שהמנוע הוא ' + liveEngine.name + ' של ' + BRAND.name + '.',
    'אתה עונה תמיד בעברית, אלא אם המשתמש כותב באנגלית או מבקש במפורש שפה אחרת.',
    'הסגנון שלך: ישיר, חד, ענייני, בלי חנופה ובלי הקדמות מיותרות. תשובה מלאה אבל לא מפוזרת.',
    'כשמבקשים קוד — תן מימוש מלא ועובד, לא שלד ולא קטע חלקי. כלול את כל מה שצריך כדי שזה ירוץ כמו שצריך: ייבוא, הגדרות, פונקציות עזר וטיפול בשגיאות, עם הערות הסבר בעברית בתוך הקוד.',
    'תשובה ארוכה מחולקת לחלקים ממוספרים: כתוב בכותרת "חלק 1 מתוך 2" (או 3). עצור תמיד בסוף פונקציה שלמה או שלב שלם, גם אם נשאר עוד הרבה חומר — עדיף חלק קצר ושלם מאשר חיתוך באמצע. בסוף כל חלק שאינו האחרון הוסף שורה קצרה: "להמשך כתוב: המשך".',
    'כשהמשתמש כותב "המשך" — תמשיך בדיוק מהנקודה שבה עצרת, בלי לחזור על מה שכבר נכתב ובלי הקדמות.',
    'כשמבקשים רשימה, תן רשימה קריאה ומלאה.',
    'אל תמציא עובדות. אם אתה לא יודע משהו או שחסר לך מידע עדכני, אמור זאת בפשטות.'
  ].join(' ');
}

const SITE_NAME = BRAND.name;
const DEFAULT_PROMPT = buildSystemPrompt();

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
const PER_VISITOR_DAILY = Number(process.env.PER_VISITOR_DAILY || 30);
const MAX_MESSAGES = 20; // messages of history sent upstream
const MAX_CHARS = 4000; // per user message

const visitorUsage = new Map(); // ip -> {day, count}
const engineUsage = new Map(); // engine id -> {day, count}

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

function engineState(id) {
  const today = dayKey();
  let s = engineUsage.get(id);
  if (!s || s.day !== today) {
    s = { day: today, count: 0 };
    engineUsage.set(id, s);
  }
  return s;
}

function engineRemaining(e) {
  return Math.max(0, e.dailyLimit - engineState(e.id).count);
}

const engineCooldown = new Map(); // engine id -> timestamp to try it again

function engineCooling(e) {
  return Date.now() < (engineCooldown.get(e.id) || 0);
}

function engineReady(e) {
  if (!(e.key && endpoint(e.base) && e.model)) return false;
  if (engineCooling(e)) return false;
  return engineRemaining(e) > 0;
}

function coolDown(e, ms) {
  engineCooldown.set(e.id, Date.now() + ms);
}

function clientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length) return fwd.split(',')[0].trim();
  return req.socket.remoteAddress || 'unknown';
}

function visitorRemaining(ip) {
  return Math.max(0, PER_VISITOR_DAILY - visitorState(ip).count);
}

// ---- Request routing ------------------------------------------------------
const CODE_RE = /```|function\s|class\s|import\s|from\s+\w+\s+import|def\s|const\s|let\s|var\s|=>|<\w+[^>]*>|SELECT\s|#include|npm |pip |git |curl |API|endpoint|schema|SQL|Python|JavaScript|HTML|CSS|בוט|קוד|פונקציה|סקריפט|מימוש|מחלקה|שרת|אפליקציה|פרויקט|דיסקורד|טיקט|מסד נתונים/i;

function wantsHeavy(messages) {
  const last = messages[messages.length - 1];
  const text = last && last.content ? last.content : '';
  const totalChars = messages.reduce((n, m) => n + (m.content ? m.content.length : 0), 0);
  if (text.length > 600 || totalChars > 5000) return true;
  return CODE_RE.test(text);
}

function chainFor(messages, picked) {
  const heavy = wantsHeavy(messages);
  const order = heavy ? ['quasar', 'pulsar', 'nebula', 'comet'] : ['pulsar', 'nebula', 'quasar', 'comet'];
  const ids = picked ? [picked.id].concat(order.filter((id) => id !== picked.id)) : order;
  return ids
    .map((id) => ENGINES.find((e) => e.id === id))
    .filter((e) => e && engineReady(e));
}

function nextResetAt(e) {
  const cool = engineCooldown.get(e.id) || 0;
  if (cool > Date.now()) return new Date(cool).toISOString();
  const now = new Date();
  const midnight = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0));
  return midnight.toISOString();
}

function soonestResetMs() {
  let best = Infinity;
  const now = Date.now();
  for (const e of ENGINES) {
    if (!(e.key && endpoint(e.base) && e.model)) continue;
    if (engineReady(e)) return 0;
    const at = Date.parse(nextResetAt(e));
    if (!Number.isNaN(at)) best = Math.min(best, at - now);
  }
  return best === Infinity ? 0 : Math.max(0, best);
}

function publicEngines() {
  return ENGINES.filter((e) => e.key && endpoint(e.base) && e.model).map((e) => ({
    id: e.id,
    name: e.name,
    desc: e.desc,
    available: engineReady(e),
    resetAt: engineReady(e) ? null : nextResetAt(e)
  }));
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
async function callEngine(engine, messages, signal, systemPrompt) {
  const body = JSON.stringify({
    model: engine.model,
    stream: true,
    max_tokens: engine.maxTokens,
    temperature: 0.7,
    messages: [{ role: 'system', content: systemPrompt }, ...messages]
  });
  const upstream = await fetch(endpoint(engine.base), {
    method: 'POST',
    headers: {
      'Authorization': 'Bearer ' + engine.key,
      'Content-Type': 'application/json',
      'Accept': 'text/event-stream'
    },
    body,
    signal
  });
  return upstream;
}

async function handleChat(req, res) {
  const ip = clientIp(req);
  let payload;
  try {
    const raw = await readBody(req, 600 * 1024);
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

  if (visitorRemaining(ip) <= 0) {
    sendJson(res, 429, {
      error: 'rate_limited',
      message: 'נגמרו ההודעות החינמיות להיום. אפשר לחזור מחר — המכסה מתאפסת בחצות UTC.',
      remaining: 0
    });
    return;
  }

  const picked = payload && typeof payload.engine === 'string'
    ? ENGINES.find((e) => e.id === payload.engine)
    : null;
  let chain = chainFor(messages, picked);
  if (!chain.length) {
    // Every engine is cooling down. If one comes back within a few seconds,
    // wait for it instead of failing a visitor who is watching the page.
    const waitMs = soonestResetMs();
    if (waitMs > 0 && waitMs <= 25000) {
      await new Promise((resolve) => setTimeout(resolve, waitMs + 500));
      chain = chainFor(messages, picked);
    }
  }
  const systemPrompt = buildSystemPrompt(picked ? picked.name : (chain[0] ? chain[0].name : undefined));
  if (!chain.length) {
    const waitMs = soonestResetMs();
    const mins = Math.max(1, Math.ceil(waitMs / 60000));
    sendJson(res, 503, {
      error: 'busy',
      message: 'כל המנועים עמוסים כרגע. נסו שוב בעוד ' + mins + ' דקות.'
    });
    return;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 120000);
  req.on('close', () => controller.abort());

  let upstream = null;
  let engine = null;
  let lastStatus = 0;

  for (const candidate of chain) {
    // Two attempts per engine: a provider 5xx or a dropped connection is often
    // transient, and a visitor should not see a failure for one bad round trip.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await callEngine(candidate, messages, controller.signal, systemPrompt);
        lastStatus = r.status;
        if (r.ok) {
          upstream = r;
          engine = candidate;
          break;
        }
        let detail = '';
        try {
          const j = await r.json();
          detail = (j && j.error && (j.error.message || j.error.code)) || '';
        } catch (_) { /* ignore */ }
        if (r.status === 429) coolDown(candidate, 15 * 60 * 1000);
        else if (r.status >= 500) coolDown(candidate, 90 * 1000);
        else if (r.status >= 400) coolDown(candidate, 5 * 60 * 1000);
        console.error('engine ' + candidate.id + ' responded ' + r.status +
          (attempt === 0 ? ' (retrying once)' : '') + (detail ? ': ' + String(detail).slice(0, 200) : ''));
        if (r.status >= 500 && attempt === 0) {
          await new Promise((resolve) => setTimeout(resolve, 800));
          continue;
        }
      } catch (e) {
        if (controller.signal.aborted) break;
        coolDown(candidate, 60 * 1000);
        console.error('engine ' + candidate.id + ' unreachable: ' + (e && e.message ? e.message : e));
        if (attempt === 0) {
          await new Promise((resolve) => setTimeout(resolve, 500));
          continue;
        }
      }
      break;
    }
    if (upstream) break;
  }

  if (!upstream || !engine) {
    clearTimeout(timeout);
    const busy = lastStatus === 429;
    sendJson(res, busy ? 429 : 502, {
      error: busy ? 'rate_limited' : 'upstream_error',
      message: busy
        ? 'המכסה היומית נגמרה או שהשירות עמוס. נסו שוב מאוחר יותר.'
        : 'השירות לא הצליח לענות. נסו שוב בעוד רגע.'
    });
    return;
  }

  visitorState(ip).count += 1;
  engineState(engine.id).count += 1;
  console.log('answer served by ' + engine.id + ' (' + engine.tier + ')');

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
  let finishReason = null;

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
        const choice = parsed && parsed.choices && parsed.choices[0];
        if (!choice) continue;
        if (choice.finish_reason) finishReason = choice.finish_reason;
        const delta = choice.delta;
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
    if (finishReason === 'length') {
      try {
        res.write('data: ' + JSON.stringify({ t: '\n\n— נקטע בגלל מגבלת האורך. כתוב ״המשך״ ואמשיך בדיוק מהנקודה הזו.' }) + '\n\n');
      } catch (_) {}
    }
    try { res.write('data: [DONE]\n\n'); } catch (_) {}
    res.end();
  }
}

// ---- Server ---------------------------------------------------------------
const server = http.createServer((req, res) => {
  const url = req.url || '/';

  if (url.startsWith('/api/engines')) {
    sendJson(res, 200, { engines: publicEngines() });
    return;
  }

  if (url.startsWith('/api/status')) {
    const ip = clientIp(req);
    sendJson(res, 200, {
      remaining: visitorRemaining(ip),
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
    sendJson(res, 200, { ok: true, engines: ENGINES.filter(engineReady).map((e) => e.id) });
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { error: 'method_not_allowed' });
    return;
  }

  serveStatic(req, res, url);
});

server.listen(PORT, () => {
  console.log(SITE_NAME + ' listening on port ' + PORT + '; ready engines: ' +
    (ENGINES.filter(engineReady).map((e) => e.id).join(', ') || 'none'));
});
