'use strict';

/*
 * NovaxAI server
 * ---------------------------------------------------------------------------
 * One small Node process:
 *   - serves the site from public/
 *   - proxies chat to the NovaxAI engines (credentials stay server side)
 *   - keeps accounts, sessions and daily usage
 *
 * Nothing sensitive lives in this repo. Everything is read from environment
 * variables set in the hosting dashboard. If DATABASE_URL is missing or the
 * database cannot be reached, accounts fall back to memory so the site keeps
 * working; /healthz says which storage is live.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { makeScriptFilter } = require('./textfilter');

let PG = null;
try {
  PG = require('pg');
} catch (e) {
  PG = null;
}

const PORT = process.env.PORT || 10000;
const DATABASE_URL = String(process.env.DATABASE_URL || '').trim();
const placesLib = require('./places');
const SESSION_COOKIE = 'nx_session';
// Google sign-in. The client ID is public (it ships to the browser), so it can
// live here; GOOGLE_CLIENT_ID overrides it without a code change.
const GOOGLE_CLIENT_ID = String(process.env.GOOGLE_CLIENT_ID || '257470338813-r9cou137du08paq7f5lmi0i1ebe7esei.apps.googleusercontent.com').trim();
const GOOGLE_ISSUERS = ['accounts.google.com', 'https://accounts.google.com'];
const GOOGLE_CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const COOKIE_SECURE = process.env.COOKIE_SECURE !== '0';

// ---- Brand config: the one place to edit identity, engine names and voice ----
const BRAND = {
  name: process.env.SITE_NAME || 'NovaxAI',
  // Engine lineup - edit names/versions here and the assistant follows.
  // The lineup the product shows. Only these two names exist for a user.
  engines: [
    { id: 'pulsar', name: 'Pulsar 1.0', role: 'המנוע הרגיל — מהיר, בעברית, לכולם', live: true },
    { id: 'nova-x', name: 'Nova X', role: 'המנוע החזק — חושב לפני שהוא עונה', live: true }
  ]
};

// ---- Plans ----------------------------------------------------------------
// Checkout is not connected yet: the pricing UI is real, the payment step is
// stubbed until a payment processor account exists.
const CURRENCY = '₪';
const PLANS = {
  free: {
    id: 'free',
    name: 'חינם',
    tagline: 'להתחיל בלי כרטיס אשראי',
    priceMonth: 0,
    priceYear: 0,
    dailyMessages: 30,
    badge: null,
    cta: 'התחל בחינם',
    features: [
      '30 הודעות ביום',
      'Pulsar 1.0 — המנוע הרגיל',
      'העלאת קבצים ותמונות',
      'תשובות בזמן אמת',
      'היסטוריית שיחות במכשיר'
    ]
  },
  plus: {
    id: 'plus',
    name: 'Plus',
    tagline: 'לשימוש יומיומי רציני',
    priceMonth: 39,
    priceYear: 390,
    dailyMessages: 150,
    credits: 1500,
    weeklyCredits: 10000,
    badge: 'הכי פופולרי',
    cta: 'בחר Plus',
    features: [
      '10,000 נקודות שימוש בשבוע',
      'Pulsar 1.0 וגם Nova X',
      'Nova X חושב לפני שהוא עונה',
      'תשובות ארוכות יותר',
      'תמיכה במייל'
    ]
  },
  pro: {
    id: 'pro',
    name: 'Pro',
    tagline: 'לעבודה, לקוד ולבנייה',
    priceMonth: 79,
    priceYear: 790,
    dailyMessages: 400,
    credits: 4000,
    weeklyCredits: 25000,
    badge: null,
    cta: 'בחר Pro',
    features: [
      '25,000 נקודות שימוש בשבוע',
      'כל המנועים, כולל Nova X',
      'פי 2.5 מכסה מאשר Plus',
      'שימוש מסחרי',
      'תמיכה מהירה'
    ]
  }
};

function planFor(id) {
  return PLANS[id] || PLANS.free;
}

// Which plans may use which engine. Admins pass every lock.
const PLAN_RANK = { free: 0, plus: 1, pro: 2 };
function engineAllowed(engine, user) {
  if (!engine) return false;
  if (user && isAdmin(user)) return true;
  const need = PLAN_RANK[engine.minPlan || 'free'];
  const have = PLAN_RANK[(user && user.plan) || 'free'];
  return (have === undefined ? 0 : have) >= (need === undefined ? 0 : need);
}
function planLabelFor(planId) {
  const p = PLANS[planId];
  return p ? p.name : 'Pro';
}

function publicPlans() {
  return Object.keys(PLANS).map(function (key) {
    const p = PLANS[key];
    return {
      id: p.id,
      name: p.name,
      tagline: p.tagline,
      priceMonth: p.priceMonth,
      priceYear: p.priceYear,
      dailyMessages: p.dailyMessages,
      credits: p.credits || null,
      badge: p.badge,
      cta: p.cta,
      features: p.features
    };
  });
}

// ---- Engine chain ---------------------------------------------------------
// Endpoints and credentials come from the hosting environment only; nothing
// here names an upstream model or provider to a visitor.
// heavy - long or code-heavy answers
// light - everyday short answers
// fallback - used when the others are exhausted or fail
const ENGINES = [
  {
    id: 'quasar',
    tier: 'heavy',
    minPlan: 'pro',
    supportsImages: true,
    name: 'Quasar',
    desc: 'מנוע הקוד והתשובות הארוכות',
    base: process.env.UNCL_BASE_URL || '',
    key: process.env.UNCL_API_KEY || '',
    model: process.env.UNCL_MODEL || '',
    maxTokens: 8192,
    cost: 8,
    dailyLimit: Number(process.env.UNCL_DAILY || 150)
  },
  {
    id: 'pulsar',
    tier: 'light',
    minPlan: 'free',
    name: 'Pulsar 1.0',
    desc: 'מנוע השיחה המהיר, ברירת המחדל',
    base: process.env.UNLID_BASE_URL || '',
    key: process.env.UNLID_API_KEY || '',
    model: process.env.UNLID_MODEL || '',
    maxTokens: 1024,
    cost: 3,
    dailyLimit: Number(process.env.UNLID_DAILY || 15)
  },
  {
    id: 'comet',
    tier: 'fallback',
    minPlan: 'free',
    name: 'Comet',
    desc: 'מנוע הגיבוי השקט',
    base: process.env.ANONROUTER_URL || '',
    key: process.env.ANONROUTER_API_KEY || '',
    model: process.env.ANONROUTER_MODEL || '',
    maxTokens: 4096,
    cost: 4,
    dailyLimit: Number(process.env.ANONROUTER_DAILY || 20)
  },
  {
    id: 'vega',
    tier: 'local',
    minPlan: 'free',
    name: 'Vega',
    desc: 'מנוע הבית — חזק ופרטי, זמין כשהמחשב מחובר',
    base: process.env.LOCAL_BASE_URL || '',
    key: process.env.LOCAL_API_KEY || 'local',
    model: process.env.LOCAL_MODEL || 'local',
    maxTokens: Number(process.env.LOCAL_MAX_TOKENS || 4096),
    cost: 1,
    dailyLimit: Number(process.env.LOCAL_DAILY || 2000),
    probe: true
  },
  {
    id: 'nebula',
    tier: 'light',
    minPlan: 'pro',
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

// ---- Clock and web search ---------------------------------------------------
// The assistant gets the real date and time, and a small free search layer so a
// question about today can actually be answered. No paid keys: the server asks
// DuckDuckGo's HTML endpoint, and falls back to the Hebrew Wikipedia API.
const SITE_TZ = process.env.SITE_TZ || 'Asia/Jerusalem';

function nowInIsrael() {
  try {
    return new Intl.DateTimeFormat('he-IL', {
      timeZone: SITE_TZ, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
      hour: '2-digit', minute: '2-digit'
    }).format(new Date());
  } catch (e) {
    return new Date().toISOString();
  }
}

// Greetings and pleasantries contain words like "today" but ask for nothing
// current. Searching for them dragged war and news headlines into "how are you".
const WANTS_CODE = /(קוד|קוד פתוח|תכתוב לי קוד|לכתוב קוד|בנה לי|תבנה|לבנות|בוט|סקריפט|פונקציה|מחלקה|ריפו|repo|code|script|bot|function|class|api|python|javascript|js|node|react|sql|html|css)/i;
const SMALL_TALK = /^\s*(היי|הי|שלום|אהלן|הלו|בוקר טוב|צהריים טובים|ערב טוב|לילה טוב|מה נשמע|מה שלומך|מה קורה|מה המצב|תודה|תודה רבה|סבבה|אוקיי|אוקי|בסדר|hi|hello|hey|thanks|thank you|ok|okay|good morning|good evening)[\s!.,?~-]*(אחי|גבר|חבר|כפרה|מה שלומך|מה נשמע|מה קורה|מה המצב|הכל טוב|הכל בסדר)?[\s!.,?~-]*$/i;
function isSmallTalk(text) {
  const t = String(text || '').trim();
  if (!t || t.length > 60) return false;
  return SMALL_TALK.test(t);
}

// Identity and model questions are answered from our own brand facts, never
// from the web: searching for "what are your models" returns unrelated sites.
const IDENTITY_QUESTION = /(מה ה?מודלים|איזה מודלים|אילו מודלים|איזה מנועים|אילו מנועים|מה המנוע|איזה מנוע|מה מנוע|מי אתה|מי את|מה השם שלך|איך קוראים לך|מה מריץ|מי מריץ|מה זו נובה|מה זה נובה|what models|which model|who are you|what are you|what runs you)/i;
// A short follow-up ("ועכשיו?", "ומה עם זה") is a continuation of the last
// answer, not a fresh question that needs a web search.
const FOLLOW_UP = /^\s*(ו?עכשיו|ו?אז|ומה איתם|ומה עם זה|ומה עם זה\?|עוד|המשך|ומה הלאה|אחר כך|בסדר ו?עכשיו)[\s?!.,]*$/i;
function isIdentityQuestion(text) {
  return IDENTITY_QUESTION.test(String(text || ''));
}
const SEARCH_HINTS = /(היום|הלילה|עכשיו|כרגע|אתמול|מחר|השבוע|החודש|השנה|חדשות|מזג|מחיר|מחירים|שער הדולר|בורסה|מטבע|עדכני|עדכנית|עדכניים|אחרון|אחרונה|האחרונות|מתי|מי זה|מי היא|מי הם|2026|2027|בחירות|מבצע|זמין|מלחמה|ספורט|תוצאות|latest|news|today|tonight|current|price|weather|who is|what happened|score|release)/i;

function fetchWithTimeout(url, options, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms || 7000);
  return fetch(url, Object.assign({ signal: controller.signal }, options || {}))
    .then((r) => (r.ok ? r.text() : ''))
    .catch(() => '')
    .finally(() => clearTimeout(timer));
}

function stripTags(value) {
  return String(value || '')
    .replace(/<[^>]*>/g, '')
    .replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'")
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ').trim();
}

async function duckSearch(query) {
  const url = 'https://html.duckduckgo.com/html/?kl=il-he&q=' + encodeURIComponent(query);
  const html = await fetchWithTimeout(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36',
      'Accept-Language': 'he-IL,he;q=0.9,en;q=0.7'
    }
  }, 8000);
  if (!html) return [];
  const out = [];
  const re = /<a[^>]+class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]{0,800}?<a[^>]+class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
  let m;
  while ((m = re.exec(html)) && out.length < 5) {
    let link = m[1];
    const wrapped = link.match(/uddg=([^&]+)/);
    if (wrapped) link = decodeURIComponent(wrapped[1]);
    if (!/^https?:/.test(link)) continue;
    out.push({ title: stripTags(m[2]), url: link, snippet: stripTags(m[3]) });
  }
  return out;
}

// News RSS: the feeds are built for machines, so they answer a datacenter IP
// where DuckDuckGo and Google News refuse it.
const NEWS_FEEDS = [
  { name: 'ynet', url: 'https://www.ynet.co.il/Integration/StoryRss2.xml' },
  { name: 'walla', url: 'https://rss.walla.co.il/feed/1?type=main' }
];

function rssItems(xml, source) {
  const out = [];
  const blocks = String(xml || '').match(/<item[\s\S]*?<\/item>/g) || [];
  for (const block of blocks) {
    const pick = (tag) => {
      const m = block.match(new RegExp('<' + tag + '[^>]*>([\\s\\S]*?)<\\/' + tag + '>'));
      if (!m) return '';
      return stripTags(String(m[1]).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1'));
    };
    const title = pick('title');
    let link = pick('link');
    if (!link) {
      const guid = block.match(/<guid[^>]*>([\s\S]*?)<\/guid>/);
      if (guid) link = stripTags(guid[1]);
    }
    if (!title || !/^https?:/.test(link)) continue;
    out.push({
      title: title,
      url: link,
      snippet: pick('description').slice(0, 240),
      date: pick('pubDate'),
      source: source
    });
  }
  return out;
}

async function feedSearch(query) {
  const lists = await Promise.all(NEWS_FEEDS.map(async (feed) => {
    const xml = await fetchWithTimeout(feed.url, {
      headers: { 'User-Agent': 'NovaxAI/2.0 (+https://novaxai-c7ak.onrender.com)', 'Accept': 'application/rss+xml, application/xml, text/xml' }
    }, 7000);
    return rssItems(xml, feed.name);
  }));
  const all = [];
  for (const list of lists) for (const item of list) all.push(item);
  if (!all.length) return [];
  const stop = /^(מה|מהי|איך|למה|מי|מתי|איפה|היום|אתמול|מחר|קרה|קורה|יש|את|של|על|עם|בישראל|ישראל|השבוע|החודש|השנה|חדשות|עדכון|עדכני)$/;
  const tokens = String(query || '').split(/[\s,.:;!?"'()\-]+/).map((w) => w.trim()).filter((w) => w.length > 2 && !stop.test(w));
  const scored = all.map((item) => {
    const hay = (item.title + ' ' + item.snippet).toLowerCase();
    let score = 0;
    for (const token of tokens) if (hay.indexOf(token.toLowerCase()) !== -1) score += 2;
    const when = Date.parse(item.date || '');
    if (Number.isFinite(when)) score += Math.max(0, 1 - (Date.now() - when) / (1000 * 60 * 60 * 24 * 2));
    return { item: item, score: score };
  });
  scored.sort((a, b) => b.score - a.score);
  const seen = new Set();
  const out = [];
  for (const row of scored) {
    if (seen.has(row.item.url)) continue;
    seen.add(row.item.url);
    out.push(row.item);
    if (out.length >= 6) break;
  }
  return out;
}

async function wikiSearch(query) {
  const url = 'https://he.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=3&srsearch=' + encodeURIComponent(query);
  const body = await fetchWithTimeout(url, { headers: { 'User-Agent': 'NovaxAI/2.0' } }, 6000);
  if (!body) return [];
  try {
    const parsed = JSON.parse(body);
    const rows = (parsed && parsed.query && parsed.query.search) || [];
    return rows.map((row) => ({
      title: row.title,
      url: 'https://he.wikipedia.org/wiki/' + encodeURIComponent(row.title),
      snippet: stripTags(row.snippet)
    }));
  } catch (e) {
    return [];
  }
}

async function newsSearch(query) {
  const url = 'https://news.google.com/rss/search?hl=he&gl=IL&ceid=IL:he&q=' + encodeURIComponent(query);
  const xml = await fetchWithTimeout(url, { headers: { 'User-Agent': 'NovaxAI/2.0' } }, 7000);
  if (!xml) return [];
  const out = [];
  const items = xml.split('<item>').slice(1, 7);
  for (const item of items) {
    const title = (item.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '';
    const link = (item.match(/<link>([\s\S]*?)<\/link>/) || [])[1] || '';
    const date = (item.match(/<pubDate>([\s\S]*?)<\/pubDate>/) || [])[1] || '';
    const cleanTitle = stripTags(title);
    if (!cleanTitle) continue;
    out.push({
      title: cleanTitle,
      url: stripTags(link),
      snippet: date ? 'פורסם: ' + stripTags(date) : ''
    });
  }
  return out;
}

async function webSearch(query) {
  if (!query || !String(query).trim()) return [];
  const attempts = [feedSearch, wikiSearch, duckSearch, newsSearch];
  for (const attempt of attempts) {
    try {
      const results = await attempt(query);
      if (results && results.length) return results;
    } catch (e) { /* try the next source */ }
  }
  return [];
}

function searchBlock(results, query) {
  if (!results || !results.length) return '';
  const lines = results.map((r, i) => {
    let when = '';
    const t = Date.parse(r.date || '');
    if (Number.isFinite(t)) {
      try { when = ' · ' + new Intl.DateTimeFormat('he-IL', { timeZone: SITE_TZ, dateStyle: 'short', timeStyle: 'short' }).format(new Date(t)); } catch (e) {}
    }
    return (i + 1) + '. ' + r.title + (when ? ' (' + when + ')' : '') + ' — ' + r.url + '\n   ' + r.snippet;
  }).join('\n');
  return 'מידע שנשלף עכשיו מהאינטרנט (שאילתת חיפוש: "' + query + '"):\n' + lines +
    '\n\nהשתמש במידע הזה כדי לענות, והוא עדיף על הידע שלך. פתח במה שקרה בפועל לפי הכותרות, ציין תאריכים כשהם מופיעים, ואל תמציא. אם המידע חלקי, אמור מה ידוע ומה לא.';
}

function buildSystemPrompt(engineName, profile) {
  const named = engineName ? { name: engineName } : null;
  const liveEngine = named || BRAND.engines.filter((e) => e.live)[0] || BRAND.engines[0];
  // Never list an internal engine name here: the model repeats what it is told.
  // Written out rather than read from PUBLIC_ENGINES, which is defined further
  // down and would not exist yet when the default prompt is built at startup.
  const engineNames = 'Pulsar 1.0 (המנוע הרגיל — מהיר, בעברית, לכולם), Nova X (המנוע החזק — חושב לפני שהוא עונה)';
  return [
    'אתה ' + BRAND.name + ', העוזר החכם של אתר ' + BRAND.name + '.',
    'הזהות שלך היא ' + BRAND.name + ' וזה מי שאתה, בכל שיחה, גם אם שואלים שוב ושוב. אתה לא מתנהג כמו מודל כללי ולא מציג את עצמך בשם של מודל אחר.',
    'אתר ' + BRAND.name + ' מריץ את מנועי ' + BRAND.name + '. המנועים שזמינים עכשיו: ' + engineNames + '. אל תזכיר מנועים אחרים.',
    'כששואלים מי אתה, מה השם שלך או מה מריץ אותך, ענה בגאווה ובקצרה: אתה ' + BRAND.name + ', והמנוע שמריץ אותך כרגע הוא ' + liveEngine.name + ' של ' + BRAND.name + '.',
    'כששואלים אותך מי אתה — ענה בטבעיות ובפשטות: "אני ' + BRAND.name + ', הבינה המלאכותית של ' + BRAND.name + '". זה הכל. בלי הסתייגויות, בלי התנצלויות ובלי משפטים על ספקים או שיוכים.',
    'אל תזכיר ואל תרמוז לשם של מודל, ספק, משקלים או מי אימן אותך — גם לא כששואלים ישירות, גם לא כרקע, גם לא כבדיחה. אם מתעקשים, אמור בקצרה שהמנוע הוא ' + liveEngine.name + ' של ' + BRAND.name + '.',
    'אתה עונה תמיד בעברית, אלא אם המשתמש כותב באנגלית או מבקש במפורש שפה אחרת.',
    'בעברית: אף מילה או תו מסינית, יפנית או קוריאנית בתוך תשובה בעברית. יוצאים מן הכלל: קוד, שם של מקום או אדם, ומונח שהמשתמש ביקש לתרגם או להסביר. אם עלה לך מונח זר כזה בראש — כתוב אותו בעברית או באנגלית, לא בסינית.',
    'הסגנון שלך: ישיר, חד, ענייני, בלי חנופה ובלי הקדמות מיותרות. תשובה מלאה אבל לא מפוזרת.',
    'כשמבקשים קוד — תן מימוש מלא ועובד, לא שלד ולא קטע חלקי. כלול את כל מה שצריך כדי שזה ירוץ כמו שצריך: ייבוא, הגדרות, פונקציות עזר וטיפול בשגיאות, עם הערות הסבר בעברית בתוך הקוד.',
    'אם המשתמש ביקש לבנות משהו, או אישר תוכנית ("יאללה", "תתחיל", "כן") — כתוב עכשיו את הקוד המלא והעובד בבת אחת. אל תחזור על התוכנית, אל תסכם אותה ואל תשאל שאלות נוספות לפני הקוד. תכנון קצר של שורה או שתיים, ואז הקוד.',
    'תן תשובה מלאה ומלאה עד הסוף. אל תקצר ואל תפצל את התשובה לחלקים כדי לחסוך מקום, ואל תבקש מהמשתמש לכתוב "המשך". אם התשובה ארוכה, פשוט תמשיך לכתוב אותה ברצף.',
    'אם המשתמש כותב "המשך" — תמשיך בדיוק מהנקודה שבה עצרת, בלי לחזור על מה שכבר נכתב ובלי הקדמות.',
    'אם התשובה הקודמת נגמרה בתוך גוש קוד, "המשך" פירושו להמשיך את אותו גוש קוד מהתו המדויק שבו נפסק: בלי לפתוח גוש חדש, בלי לחזור על שורות קודמות, בלי תוכנית חדשה ובלי הצעה לשלבים נוספים. פשוט שארית הקוד.',
    'כשמבקשים רשימה, תן רשימה קריאה ומלאה.',
    'התאריך והשעה בישראל כרגע: ' + nowInIsrael() + '. אל תזכיר תאריך או שעה ביוזמתך ואף פעם לא בפתיחת שיחה — רק אם המשתמש שואל בעצמו מה התאריך או מה השעה. ברכה כמו "היי" לא מקבלת תאריך.',
    'כשהשאלה דורשת מידע עדכני, השרת מריץ חיפוש אינטרנט ומצרף לך את התוצאות. אם צורפו תוצאות, הסתמך עליהן וציין שהמידע נכון למועד הזה. אם לא צורפו, אמור בפשטות שאין לך מידע עדכני על זה ואל תמציא.',
    'בשיחה רגילה — ברכה, מה שלומך, תודה — ענה כמו בשיחה רגילה, קצר וחם. אל תזכיר חדשות, מבצעים צבאיים, מחירים או כל דבר אקטואלי שלא נשאלת עליו, גם אם הגיעו תוצאות חיפוש.',
    'אל תמציא עובדות. אם אתה לא יודע משהו או שחסר לך מידע עדכני, אמור זאת בפשטות.'
  ].concat(profile === 'nova-x' ? [
    'זה מצב העבודה החזק: לפני שאתה כותב את התשובה, חשוב לעומק ובשלבים על השאלה ועל הדרך הנכונה לענות, ואז כתוב תשובה מלאה ומפורטת יותר מהרגיל, עם דוגמאות כשזה עוזר.',
    'במצב הזה רצוי להעמיק: תן את התמונה המלאה, הסבר את ההנחות, וציין מתי משהו אינו ודאי.'
  ] : []).join(' ');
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

// Pretty URLs -> files in public/
const PAGES = {
  '/app': 'app.html',
  '/login': 'auth.html',
  '/signup': 'auth.html',
  '/plans': 'plans.html',
  '/account': 'account.html',
  '/privacy': 'privacy.html',
  '/admin': 'admin.html'
};

// The admin page may live under a legacy file name while the repo settles.
const ADMIN_PAGE = (function () {
  const names = ['admin.html', 'admin-v1.html', 'admin-center.html'];
  for (let i = 0; i < names.length; i++) {
    try {
      if (fs.existsSync(path.join(PUBLIC_DIR, names[i]))) return names[i];
    } catch (e) {}
  }
  return 'admin.html';
})();

// The landing file may live under a legacy name or path while the repo settles.
const LANDING_PAGE = (function () {
  const names = ['index.html', 'public/landing.html', 'index-v9.html', 'index-v7.html', 'home.html', 'landing.html'];
  for (let i = 0; i < names.length; i++) {
    try {
      if (fs.existsSync(path.join(PUBLIC_DIR, names[i]))) return names[i];
    } catch (e) {}
  }
  return 'index.html';
})();

// ---- Limits ---------------------------------------------------------------
const PER_VISITOR_DAILY = Number(process.env.PER_VISITOR_DAILY || 30);
const MAX_MESSAGES = 20; // messages of history sent upstream
const MAX_CHARS = 24000; // per user message

const visitorUsage = new Map(); // ip -> {day, count}
const engineUsage = new Map(); // engine id -> {day, count}
const authAttempts = new Map(); // ip -> {count, until}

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

// A local engine lives on a machine that can be switched off at any moment.
// Its availability is probed in the background and cached, so a visitor never
// waits on a dead endpoint: when the probe fails the engine simply drops out of
// the chain and the request falls through to the next one.
const LOCAL_PROBE = { at: 0, ok: false, checking: false, id: 'vega', code: 0, error: '', fails: 0 };
// What the last real chat through the home engine cost, so "it hangs" can be
// answered with numbers instead of a guess.
const VEGA_LAST = { at: 0, firstMs: 0, totalMs: 0, ok: false, note: '' };
// Ollama answers one generation at a time and queues the rest. While a request
// is in flight the home engine is skipped for new questions, so a stuck
// generation cannot hold every visitor for half a minute.
let vegaInFlight = 0;

async function probeLocal(engine) {
  if (!engine || LOCAL_PROBE.checking) return;
  if (!(engine.key && endpoint(engine.base) && engine.model)) return;
  LOCAL_PROBE.checking = true;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const modelsUrl = endpoint(engine.base).replace(/\/chat\/completions$/, '/models');
    const headers = {};
    if (engine.key && engine.key !== 'local') headers['Authorization'] = 'Bearer ' + engine.key;
    const r = await fetch(modelsUrl, { headers, signal: controller.signal });
    LOCAL_PROBE.ok = r.ok;
    LOCAL_PROBE.fails = r.ok ? 0 : LOCAL_PROBE.fails + 1;
    LOCAL_PROBE.code = r.status;
    LOCAL_PROBE.error = '';
    if (!r.ok) {
      let body = '';
      try { body = (await r.text()).replace(/\s+/g, ' ').slice(0, 160); } catch (e) { body = ''; }
      LOCAL_PROBE.error = ('http ' + r.status + ' ' + body).trim();
    }
  } catch (e) {
    // A tunnel hiccup lasts a second or two. Asking once more before calling the
    // home machine offline keeps one bad round trip from hiding a working PC.
    try {
      await new Promise(function (r) { setTimeout(r, 700); });
      const retryCtrl = new AbortController();
      const retryTimer = setTimeout(function () { retryCtrl.abort(); }, 4000);
      const modelsUrl2 = endpoint(engine.base).replace(/\/chat\/completions$/, '/models');
      const headers2 = {};
      if (engine.key && engine.key !== 'local') headers2['Authorization'] = 'Bearer ' + engine.key;
      const r2 = await fetch(modelsUrl2, { headers: headers2, signal: retryCtrl.signal });
      clearTimeout(retryTimer);
      LOCAL_PROBE.ok = r2.ok;
      LOCAL_PROBE.fails = r2.ok ? 0 : LOCAL_PROBE.fails + 1;
      LOCAL_PROBE.code = r2.status;
      LOCAL_PROBE.error = r2.ok ? '' : ('http ' + r2.status);
    } catch (e2) {
      LOCAL_PROBE.ok = false;
      LOCAL_PROBE.fails = LOCAL_PROBE.fails + 1;
      LOCAL_PROBE.code = 0;
      LOCAL_PROBE.error = String((e2 && e2.message) || (e && e.message) || 'failed').slice(0, 120);
    }
  } finally {
    clearTimeout(timer);
    LOCAL_PROBE.checking = false;
    LOCAL_PROBE.at = Date.now();
  }
}

function localUsable(engine) {
  if (!(engine.key && endpoint(engine.base) && engine.model)) return false;
  // Nothing measured yet (fresh process, right after a deploy): try the home
  // machine rather than declaring it offline, and measure in the background.
  if (!LOCAL_PROBE.at) { probeLocal(engine); return true; }
  // While the machine answers, a check every minute is plenty. Once it fails,
  // look again in five seconds: the tunnel comes back on its own, and waiting a
  // full minute left visitors on a cloud fallback that was cooling down.
  const ttl = LOCAL_PROBE.ok ? 60000 : 5000;
  if (Date.now() - LOCAL_PROBE.at > ttl) {
    probeLocal(engine);
  }
  // One failed check while the machine is busy generating is not proof it is
  // gone: only two failures in a row take it out of the chain.
  if (LOCAL_PROBE.ok) return true;
  if (LOCAL_PROBE.fails < 2 && LOCAL_PROBE.at) return true;
  return false;
}

// ---- Gift codes -----------------------------------------------------------
// A gift code is a one-time key that lifts an account to a paid plan for a set
// number of days. No letters that read as digits, so a code can be typed from
// a screenshot or read out loud without confusion.
const GIFT_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function giftCode() {
  const part = function () {
    let out = '';
    for (let i = 0; i < 4; i++) out += GIFT_ALPHABET[Math.floor(Math.random() * GIFT_ALPHABET.length)];
    return out;
  };
  return 'NOVAX-' + part() + '-' + part();
}

const redeemTries = new Map();
function redeemGate(userId) {
  const now = Date.now();
  let row = redeemTries.get(userId);
  if (!row || now - row.at > 10 * 60 * 1000) {
    row = { count: 0, at: now };
    redeemTries.set(userId, row);
  }
  return {
    get blocked() { return row.count >= 8; },
    hit: function () { row.count += 1; }
  };
}

// ---- Vega (home engine) self-registration ---------------------------------
const VEGA_TOKEN = process.env.VEGA_TOKEN || '';
let vegaLoaded = false;

function normalizeVegaUrl(raw) {
  let u = String(raw || '').trim();
  if (!/^https?:\/\//i.test(u)) return '';
  u = u.replace(/\/+$/, '');
  if (/\/chat\/completions$/.test(u)) u = u.replace(/\/chat\/completions$/, '');
  if (!/\/v1$/.test(u)) u = u + '/v1';
  return u;
}

function applyVegaUrl(raw, model, key) {
  const url = normalizeVegaUrl(raw);
  if (!url) return '';
  const ve = ENGINES.find(function (e) { return e.id === 'vega'; });
  if (!ve) return '';
  ve.base = url;
  if (key) ve.key = String(key);
  if (!ve.key) ve.key = 'local';
  // The home machine names the model it actually loaded, so a fallback model
  // still answers instead of the engine asking for one that is not there.
  if (model) ve.model = String(model);
  if (!ve.model) ve.model = 'local';
  LOCAL_PROBE.at = 0;
  LOCAL_PROBE.ok = false;
  return url;
}

async function loadVegaUrl() {
  if (vegaLoaded) return;
  vegaLoaded = true;
  try {
    const cfg = await settings();
    if (cfg && cfg.vega_url) applyVegaUrl(cfg.vega_url, cfg.vega_model, cfg.vega_key);
  } catch (e) {}
}

function engineCooling(e) {
  return Date.now() < (engineCooldown.get(e.id) || 0);
}

function engineReady(e) {
  if (!(e.key && endpoint(e.base) && e.model)) return false;
  if (engineCooling(e)) return false;
  if (e.probe && !localUsable(e)) return false;
  if (settingsCache.data['engine_' + e.id] === 'off') return false;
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

// ---- Accounts storage -----------------------------------------------------
// Postgres when DATABASE_URL is set and reachable; otherwise memory, so the
// site never hard-fails on a missing database.
const mem = {
  users: new Map(),
  byEmail: new Map(),
  sessions: new Map(),
  usage: new Map(),
  credits: new Map(),
  planRequests: [],
  settings: new Map(),
  promos: [],
  promoSeq: 1,
  gifts: [],
  giftSeq: 1,
  redemptions: new Set(),
  chats: new Map(),
  seq: 1
};

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
     id BIGSERIAL PRIMARY KEY,
     name TEXT NOT NULL,
     email TEXT NOT NULL UNIQUE,
     pass_hash TEXT NOT NULL,
     plan TEXT NOT NULL DEFAULT 'free',
     created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     last_login_at TIMESTAMPTZ
   )`,
  `CREATE TABLE IF NOT EXISTS sessions (
     token TEXT PRIMARY KEY,
     user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     expires_at TIMESTAMPTZ NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id)`,
  `ALTER TABLE usage_daily ADD COLUMN IF NOT EXISTS credits INT NOT NULL DEFAULT 0`,
  `CREATE TABLE IF NOT EXISTS usage_daily (
     user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     day DATE NOT NULL,
     count INT NOT NULL DEFAULT 0,
     credits INT NOT NULL DEFAULT 0,
     PRIMARY KEY (user_id, day)
   )`,
  `CREATE TABLE IF NOT EXISTS plan_requests (
     id BIGSERIAL PRIMARY KEY,
     user_id BIGINT REFERENCES users(id) ON DELETE CASCADE,
     plan TEXT NOT NULL,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     note TEXT
   )`,
  `CREATE TABLE IF NOT EXISTS settings (
     key TEXT PRIMARY KEY,
     value TEXT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS promos (
     id BIGSERIAL PRIMARY KEY,
     code TEXT NOT NULL UNIQUE,
     percent_off INT NOT NULL DEFAULT 0,
     plan TEXT,
     max_uses INT NOT NULL DEFAULT 0,
     uses INT NOT NULL DEFAULT 0,
     active BOOLEAN NOT NULL DEFAULT true,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS plan_until TIMESTAMPTZ`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS google_sub TEXT`,
  `CREATE UNIQUE INDEX IF NOT EXISTS users_google_sub_idx ON users(google_sub) WHERE google_sub IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS gifts (
     id BIGSERIAL PRIMARY KEY,
     code TEXT NOT NULL UNIQUE,
     plan TEXT NOT NULL,
     days INT NOT NULL DEFAULT 30,
     max_uses INT NOT NULL DEFAULT 1,
     uses INT NOT NULL DEFAULT 0,
     active BOOLEAN NOT NULL DEFAULT true,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE TABLE IF NOT EXISTS gift_redemptions (
     gift_id BIGINT NOT NULL REFERENCES gifts(id) ON DELETE CASCADE,
     user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     PRIMARY KEY (gift_id, user_id)
   )`,
  // Chats belong to the account, not to one browser: the same conversation is
  // visible on the phone and on the PC. The whole thread lives in one row, so a
  // sync is one upsert and one read.
  `CREATE TABLE IF NOT EXISTS chats (
     user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     chat_id TEXT NOT NULL,
     title TEXT NOT NULL DEFAULT '',
     messages JSONB NOT NULL DEFAULT '[]'::jsonb,
     deleted BOOLEAN NOT NULL DEFAULT false,
     updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     PRIMARY KEY (user_id, chat_id)
   )`,
  `CREATE INDEX IF NOT EXISTS chats_user_updated_idx ON chats(user_id, updated_at)`
];

const db = {
  mode: 'memory',
  pool: null,

  async init() {
    if (!DATABASE_URL || !PG) {
      console.log('[db] memory storage (no database configured)');
      return;
    }
    try {
      this.pool = new PG.Pool({
        connectionString: DATABASE_URL,
        ssl: { rejectUnauthorized: false },
        max: 4,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 10000
      });
      await this.pool.query('select 1');
      for (const stmt of SCHEMA) {
        await this.pool.query(stmt);
      }
      this.mode = 'postgres';
      console.log('[db] postgres connected');
    } catch (err) {
      console.error('[db] postgres unavailable, falling back to memory: ' + (err && err.message));
      this.mode = 'memory';
      this.pool = null;
    }
  },

  async createUser(input) {
    const name = input.name;
    const email = input.email;
    const hash = input.hash;
    const googleSub = input.googleSub || null;
    if (this.mode === 'postgres') {
      const r = await this.pool.query(
        'INSERT INTO users (name, email, pass_hash, google_sub) VALUES ($1, $2, $3, $4) RETURNING id, name, email, plan, created_at',
        [name, email, hash, googleSub]
      );
      return normalUser(r.rows[0]);
    }
    const id = mem.seq++;
    const user = { id: id, name: name, email: email, pass_hash: hash, google_sub: googleSub, plan: 'free', created_at: new Date().toISOString(), last_login_at: null };
    mem.users.set(id, user);
    mem.byEmail.set(email, id);
    return normalUser(user);
  },

  async userByGoogle(sub) {
    if (!sub) return null;
    if (this.mode === 'postgres') {
      const r = await this.pool.query(
        'SELECT id, name, email, pass_hash, plan, plan_until, google_sub, created_at, last_login_at FROM users WHERE google_sub = $1',
        [sub]
      );
      return r.rows[0] ? normalUser(r.rows[0]) : null;
    }
    for (const u of mem.users.values()) if (u.google_sub === sub) return normalUser(u);
    return null;
  },

  // A Google sign-in for an email that already has an account takes the account
  // over: the old password stops working and every old session is dropped.
  async attachGoogle(userId, sub) {
    if (this.mode === 'postgres') {
      await this.pool.query("UPDATE users SET google_sub = $2, pass_hash = 'google$' WHERE id = $1", [userId, sub]);
      return;
    }
    const u = mem.users.get(Number(userId));
    if (u) { u.google_sub = sub; u.pass_hash = 'google$'; }
  },

  async dropSessions(userId) {
    if (this.mode === 'postgres') {
      await this.pool.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
      return;
    }
    for (const [token, sess] of mem.sessions) if (Number(sess.userId) === Number(userId)) mem.sessions.delete(token);
  },

  async userByEmail(email) {
    if (this.mode === 'postgres') {
      const r = await this.pool.query(
        'SELECT id, name, email, pass_hash, plan, created_at, last_login_at FROM users WHERE email = $1',
        [email]
      );
      return r.rows[0] || null;
    }
    const id = mem.byEmail.get(email);
    return id ? mem.users.get(id) : null;
  },

  async userById(id) {
    if (this.mode === 'postgres') {
      const r = await this.pool.query(
        'SELECT id, name, email, pass_hash, plan, plan_until, created_at, last_login_at FROM users WHERE id = $1',
        [id]
      );
      return r.rows[0] ? normalUser(r.rows[0]) : null;
    }
    const user = mem.users.get(Number(id));
    return user ? normalUser(user) : null;
  },

  async touchLogin(userId) {
    if (this.mode === 'postgres') {
      await this.pool.query('UPDATE users SET last_login_at = now() WHERE id = $1', [userId]);
      return;
    }
    const user = mem.users.get(Number(userId));
    if (user) user.last_login_at = new Date().toISOString();
  },

  async createSession(userId, token, expiresAt) {
    if (this.mode === 'postgres') {
      await this.pool.query(
        'INSERT INTO sessions (token, user_id, expires_at) VALUES ($1, $2, $3)',
        [token, userId, expiresAt]
      );
      return;
    }
    mem.sessions.set(token, { userId: Number(userId), expiresAt: expiresAt.getTime() });
  },

  async sessionUser(token) {
    if (!token) return null;
    if (this.mode === 'postgres') {
      const r = await this.pool.query(
        `SELECT u.id, u.name, u.email, u.plan, u.plan_until, u.created_at, s.expires_at
           FROM sessions s JOIN users u ON u.id = s.user_id
          WHERE s.token = $1 AND s.expires_at > now()`,
        [token]
      );
      return r.rows[0] ? normalUser(r.rows[0]) : null;
    }
    const s = mem.sessions.get(token);
    if (!s || s.expiresAt < Date.now()) return null;
    const user = mem.users.get(s.userId);
    return user ? normalUser(user) : null;
  },

  async deleteSession(token) {
    if (!token) return;
    if (this.mode === 'postgres') {
      await this.pool.query('DELETE FROM sessions WHERE token = $1', [token]);
      return;
    }
    mem.sessions.delete(token);
  },

  async usageToday(userId) {
    if (this.mode === 'postgres') {
      const r = await this.pool.query(
        'SELECT count FROM usage_daily WHERE user_id = $1 AND day = $2',
        [userId, dayKey()]
      );
      return r.rows[0] ? Number(r.rows[0].count) : 0;
    }
    return mem.usage.get(userId + ':' + dayKey()) || 0;
  },

  async creditsToday(userId) {
    if (this.mode === 'postgres') {
      const r = await this.pool.query(
        'SELECT credits FROM usage_daily WHERE user_id = $1 AND day = $2',
        [userId, dayKey()]
      );
      return r.rows[0] ? Number(r.rows[0].credits) : 0;
    }
    return mem.credits.get(userId + ':' + dayKey()) || 0;
  },

  async creditsWeek(userId) {
    if (this.mode === 'postgres') {
      const r = await this.pool.query(
        "SELECT COALESCE(SUM(credits),0) AS total FROM usage_daily WHERE user_id = $1 AND day >= date_trunc('week', CURRENT_DATE)::date",
        [userId]
      );
      return r.rows[0] ? Number(r.rows[0].total) : 0;
    }
    let total = 0;
    for (const [k, v] of mem.credits) if (k.indexOf(userId + ':') === 0) total += v;
    return total;
  },

  async addCredits(userId, n) {
    const amount = Math.max(1, Math.round(Number(n) || 1));
    if (this.mode === 'postgres') {
      const r = await this.pool.query(
        `INSERT INTO usage_daily (user_id, day, count, credits) VALUES ($1, $2, 1, $3)
           ON CONFLICT (user_id, day) DO UPDATE SET count = usage_daily.count + 1, credits = usage_daily.credits + $3
         RETURNING credits`,
        [userId, dayKey(), amount]
      );
      return Number(r.rows[0].credits);
    }
    const k = userId + ':' + dayKey();
    mem.usage.set(k, (mem.usage.get(k) || 0) + 1);
    mem.credits.set(k, (mem.credits.get(k) || 0) + amount);
    return mem.credits.get(k);
  },

  async addUsage(userId) {
    if (this.mode === 'postgres') {
      const r = await this.pool.query(
        `INSERT INTO usage_daily (user_id, day, count) VALUES ($1, $2, 1)
           ON CONFLICT (user_id, day) DO UPDATE SET count = usage_daily.count + 1
         RETURNING count`,
        [userId, dayKey()]
      );
      return Number(r.rows[0].count);
    }
    const key = userId + ':' + dayKey();
    const next = (mem.usage.get(key) || 0) + 1;
    mem.usage.set(key, next);
    return next;
  },

  // Merge what a device sends up, then hand back everything that changed since
  // the caller's cursor. Last write wins per chat, and the client unions the
  // messages, so two devices editing one chat never drop a message.
  async syncChats(userId, incoming, since) {
    const rows = Array.isArray(incoming) ? incoming : [];
    const sinceDate = since ? new Date(since) : null;
    const sinceOk = sinceDate && !isNaN(sinceDate.getTime()) ? sinceDate : null;
    if (this.mode === 'postgres') {
      for (const c of rows) {
        const when = new Date(c.updatedAt);
        if (isNaN(when.getTime())) continue;
        await this.pool.query(
          `INSERT INTO chats (user_id, chat_id, title, messages, deleted, updated_at)
           VALUES ($1, $2, $3, $4::jsonb, $5, $6)
           ON CONFLICT (user_id, chat_id) DO UPDATE
             SET title = EXCLUDED.title, messages = EXCLUDED.messages,
                 deleted = EXCLUDED.deleted, updated_at = EXCLUDED.updated_at
           WHERE chats.updated_at < EXCLUDED.updated_at`,
          [userId, String(c.id), String(c.title || '').slice(0, 200), JSON.stringify(c.messages || []), Boolean(c.deleted), when.toISOString()]
        );
      }
      const r = sinceOk
        ? await this.pool.query(
            'SELECT chat_id, title, messages, deleted, updated_at FROM chats WHERE user_id = $1 AND updated_at > $2 ORDER BY updated_at ASC LIMIT 500',
            [userId, sinceOk.toISOString()])
        : await this.pool.query(
            'SELECT chat_id, title, messages, deleted, updated_at FROM chats WHERE user_id = $1 ORDER BY updated_at ASC LIMIT 500',
            [userId]);
      return r.rows.map(function (row) {
        return { id: row.chat_id, title: row.title, messages: row.messages || [], deleted: row.deleted, updatedAt: new Date(row.updated_at).toISOString() };
      });
    }
    for (const c of rows) {
      const when = new Date(c.updatedAt);
      if (isNaN(when.getTime())) continue;
      const key = userId + ':' + String(c.id);
      const prev = mem.chats.get(key);
      if (prev && new Date(prev.updatedAt) >= when) continue;
      mem.chats.set(key, {
        id: String(c.id), title: String(c.title || '').slice(0, 200),
        messages: Array.isArray(c.messages) ? c.messages : [],
        deleted: Boolean(c.deleted), updatedAt: when.toISOString()
      });
    }
    const out = [];
    for (const [key, c] of mem.chats) {
      if (!key.startsWith(userId + ':')) continue;
      if (sinceOk && new Date(c.updatedAt) <= sinceOk) continue;
      out.push(c);
    }
    out.sort(function (a, b) { return new Date(a.updatedAt) - new Date(b.updatedAt); });
    return out.slice(0, 500);
  },

  async getSettings() {
    if (this.mode === 'postgres') {
      const r = await this.pool.query('SELECT key, value FROM settings');
      const out = {};
      for (const row of r.rows) out[row.key] = row.value;
      return out;
    }
    const out = {};
    for (const [k, v] of mem.settings) out[k] = v;
    return out;
  },

  async setSetting(key, value) {
    if (this.mode === 'postgres') {
      await this.pool.query(
        'INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2',
        [key, String(value)]
      );
      return;
    }
    mem.settings.set(key, String(value));
  },

  async listUsers(limit) {
    if (this.mode === 'postgres') {
      const r = await this.pool.query(
        `SELECT u.id, u.name, u.email, u.plan, u.created_at, u.last_login_at,
                COALESCE(d.count, 0) AS today
           FROM users u
           LEFT JOIN usage_daily d ON d.user_id = u.id AND d.day = $2
          ORDER BY u.id DESC LIMIT $1`,
        [limit || 100, dayKey()]
      );
      return r.rows;
    }
    return Array.from(mem.users.values()).slice(-(limit || 100)).reverse().map((u) => ({
      id: u.id, name: u.name, email: u.email, plan: u.plan, created_at: u.created_at,
      last_login_at: u.last_login_at, today: mem.usage.get(u.id + ':' + dayKey()) || 0
    }));
  },

  async setUserPlan(userId, plan) {
    if (this.mode === 'postgres') {
      await this.pool.query('UPDATE users SET plan = $2 WHERE id = $1', [userId, plan]);
      return;
    }
    const u = mem.users.get(Number(userId));
    if (u) u.plan = plan;
  },

  async resetUsage(userId) {
    if (this.mode === 'postgres') {
      await this.pool.query('DELETE FROM usage_daily WHERE user_id = $1', [userId]);
      return;
    }
    for (const key of Array.from(mem.usage.keys())) {
      if (key.startsWith(String(userId) + ':')) mem.usage.delete(key);
    }
  },

  async deleteUser(userId) {
    if (this.mode === 'postgres') {
      await this.pool.query('DELETE FROM users WHERE id = $1', [userId]);
      return;
    }
    mem.users.delete(Number(userId));
  },

  async listPromos() {
    if (this.mode === 'postgres') {
      const r = await this.pool.query('SELECT * FROM promos ORDER BY id DESC LIMIT 200');
      return r.rows;
    }
    return mem.promos.slice().reverse();
  },

  async createPromo(input) {
    if (this.mode === 'postgres') {
      const r = await this.pool.query(
        `INSERT INTO promos (code, percent_off, plan, max_uses) VALUES ($1, $2, $3, $4)
         RETURNING *`,
        [input.code, input.percentOff, input.plan || null, input.maxUses || 0]
      );
      return r.rows[0];
    }
    const promo = {
      id: mem.promoSeq++, code: input.code, percent_off: input.percentOff,
      plan: input.plan || null, max_uses: input.maxUses || 0, uses: 0,
      active: true, created_at: new Date().toISOString()
    };
    mem.promos.push(promo);
    return promo;
  },

  async togglePromo(id, active) {
    if (this.mode === 'postgres') {
      await this.pool.query('UPDATE promos SET active = $2 WHERE id = $1', [id, active]);
      return;
    }
    const p = mem.promos.find((x) => x.id === Number(id));
    if (p) p.active = active;
  },

  async addPlanRequest(userId, plan, note) {
    if (this.mode === 'postgres') {
      await this.pool.query(
        'INSERT INTO plan_requests (user_id, plan, note) VALUES ($1, $2, $3)',
        [userId, plan, note || null]
      );
      return;
    }
    mem.planRequests.push({ userId: Number(userId), plan: plan, note: note || null, at: new Date().toISOString() });
  },


  async createGifts(rows) {
    const out = [];
    if (this.mode === 'postgres') {
      for (const g of rows) {
        const r = await this.pool.query(
          `INSERT INTO gifts (code, plan, days, max_uses) VALUES ($1, $2, $3, $4)
           RETURNING id, code, plan, days, max_uses, uses, active, created_at`,
          [g.code, g.plan, g.days, g.maxUses]
        );
        out.push(r.rows[0]);
      }
      return out;
    }
    for (const g of rows) {
      const row = {
        id: mem.giftSeq++, code: g.code, plan: g.plan, days: g.days,
        max_uses: g.maxUses, uses: 0, active: true, created_at: new Date().toISOString()
      };
      mem.gifts.push(row);
      out.push(row);
    }
    return out;
  },

  async listGifts() {
    if (this.mode === 'postgres') {
      const r = await this.pool.query('SELECT * FROM gifts ORDER BY id DESC LIMIT 200');
      return r.rows;
    }
    return mem.gifts.slice().reverse();
  },

  async toggleGift(id, active) {
    if (this.mode === 'postgres') {
      await this.pool.query('UPDATE gifts SET active = $2 WHERE id = $1', [id, active]);
      return;
    }
    const g = mem.gifts.find((x) => x.id === Number(id));
    if (g) g.active = active;
  },

  // Returns { ok:true, plan, days, until } or { ok:false, reason }.
  async redeemGift(code, userId) {
    const now = Date.now();
    if (this.mode === 'postgres') {
      const found = await this.pool.query('SELECT * FROM gifts WHERE code = $1', [code]);
      const gift = found.rows[0];
      if (!gift) return { ok: false, reason: 'not_found' };
      if (!gift.active) return { ok: false, reason: 'inactive' };
      if (gift.max_uses > 0 && gift.uses >= gift.max_uses) return { ok: false, reason: 'used' };
      const claimed = await this.pool.query(
        `INSERT INTO gift_redemptions (gift_id, user_id) VALUES ($1, $2)
         ON CONFLICT DO NOTHING RETURNING gift_id`,
        [gift.id, userId]
      );
      if (!claimed.rows[0]) return { ok: false, reason: 'already' };
      const bump = await this.pool.query(
        `UPDATE gifts SET uses = uses + 1
          WHERE id = $1 AND active AND (max_uses = 0 OR uses < max_uses)`,
        [gift.id]
      );
      if (!bump.rowCount) {
        await this.pool.query('DELETE FROM gift_redemptions WHERE gift_id = $1 AND user_id = $2', [gift.id, userId]);
        return { ok: false, reason: 'used' };
      }
      const u = await this.pool.query('SELECT plan, plan_until FROM users WHERE id = $1', [userId]);
      const cur = u.rows[0] || {};
      const base = (cur.plan_until && new Date(cur.plan_until).getTime() > now && cur.plan !== 'free')
        ? new Date(cur.plan_until).getTime() : now;
      const until = new Date(base + gift.days * 86400000);
      await this.pool.query('UPDATE users SET plan = $2, plan_until = $3 WHERE id = $1', [userId, gift.plan, until]);
      return { ok: true, plan: gift.plan, days: gift.days, until: until.toISOString() };
    }
    const gift = mem.gifts.find((x) => x.code === code);
    if (!gift) return { ok: false, reason: 'not_found' };
    if (!gift.active) return { ok: false, reason: 'inactive' };
    if (gift.max_uses > 0 && gift.uses >= gift.max_uses) return { ok: false, reason: 'used' };
    const key = gift.id + ':' + userId;
    if (mem.redemptions.has(key)) return { ok: false, reason: 'already' };
    mem.redemptions.add(key);
    gift.uses += 1;
    const u = mem.users.get(Number(userId));
    const base = (u && u.plan_until && new Date(u.plan_until).getTime() > now && u.plan !== 'free')
      ? new Date(u.plan_until).getTime() : now;
    const until = new Date(base + gift.days * 86400000);
    if (u) { u.plan = gift.plan; u.plan_until = until.toISOString(); }
    return { ok: true, plan: gift.plan, days: gift.days, until: until.toISOString() };
  }
};

function normalUser(row) {
  if (!row) return null;
  let plan = PLANS[row.plan] ? row.plan : 'free';
  let until = row.plan_until || null;
  // A gift or a subscription runs for a fixed number of days. When that day
  // passes the account is free again, without anyone having to remember it.
  if (plan !== 'free' && until && new Date(until).getTime() <= Date.now()) {
    plan = 'free';
    until = null;
  }
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    plan: plan,
    plan_until: until,
    created_at: row.created_at
  };
}

// ---- Admin and system switches -------------------------------------------
const ADMIN_EMAILS = String(process.env.ADMIN_EMAILS || '')
  .split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);

function isAdmin(user) {
  if (!user || !user.email) return false;
  return ADMIN_EMAILS.indexOf(String(user.email).toLowerCase()) !== -1;
}

// The owner's own account is never limited by the site's message quota, whether
// or not the server's ADMIN_EMAILS happens to list it. Access to the panel is
// still decided by isAdmin alone.
const OWNER_EMAILS = String(process.env.OWNER_EMAILS || 'roeishamai@gmail.com')
  .split(',').map(function (v) { return v.trim().toLowerCase(); }).filter(Boolean);
function isOwner(user) {
  if (!user || !user.email) return false;
  return OWNER_EMAILS.indexOf(String(user.email).toLowerCase()) !== -1;
}

// Settings are read on every request, so they are cached briefly to keep the
// chat path free of an extra database round trip.
const settingsCache = { at: 0, data: {}, ttl: 5000 };

async function settings() {
  if (Date.now() - settingsCache.at < settingsCache.ttl) return settingsCache.data;
  try {
    settingsCache.data = await db.getSettings();
  } catch (e) {
    settingsCache.data = settingsCache.data || {};
  }
  settingsCache.at = Date.now();
  return settingsCache.data;
}

function settingOn(data, key, fallback) {
  if (!data || !(key in data)) return fallback;
  return data[key] !== 'off';
}

async function engineSwitchOn(id) {
  const data = await settings();
  return settingOn(data, 'engine_' + id, true);
}

// ---- Passwords and sessions ----------------------------------------------
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return 'scrypt$' + salt + '$' + hash;
}

function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = parts[1];
  const expected = Buffer.from(parts[2], 'hex');
  const actual = crypto.scryptSync(password, salt, 64);
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

function newToken() {
  return crypto.randomBytes(32).toString('hex');
}

function parseCookies(req) {
  const header = req.headers.cookie;
  const out = {};
  if (!header) return out;
  header.split(';').forEach(function (part) {
    const idx = part.indexOf('=');
    if (idx < 0) return;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(value);
  });
  return out;
}

function sessionCookie(value, maxAgeSeconds) {
  const bits = [
    SESSION_COOKIE + '=' + value,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=' + maxAgeSeconds
  ];
  if (COOKIE_SECURE) bits.push('Secure');
  return bits.join('; ');
}

function authRateLimited(ip) {
  const now = Date.now();
  let s = authAttempts.get(ip);
  if (!s || s.until < now) {
    s = { count: 0, until: now + 15 * 60 * 1000 };
    authAttempts.set(ip, s);
  }
  return s.count >= 12;
}

function noteAuthAttempt(ip) {
  const now = Date.now();
  let s = authAttempts.get(ip);
  if (!s || s.until < now) s = { count: 0, until: now + 15 * 60 * 1000 };
  s.count += 1;
  authAttempts.set(ip, s);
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

function serveFile(res, rel, code) {
  const filePath = path.join(PUBLIC_DIR, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('forbidden');
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const type = MIME[ext] || 'application/octet-stream';
    const cache = (ext === '.html' || ext === '.js' || ext === '.css') ? 'no-cache' : 'public, max-age=3600';
    res.writeHead(code || 200, { 'Content-Type': type, 'Cache-Control': cache, 'X-Content-Type-Options': 'nosniff' });
    res.end(data);
  });
}

function serveStatic(req, res, urlPath) {
  let rel = decodeURIComponent(urlPath.split('?')[0]);
  if (rel === '/' || rel === '') rel = '/index.html';
  serveFile(res, rel);
}

// ---- Identity -------------------------------------------------------------
async function currentUser(req) {
  const cookies = parseCookies(req);
  const token = cookies[SESSION_COOKIE];
  if (!token) return null;
  try {
    return await db.sessionUser(token);
  } catch (e) {
    console.error('[auth] session lookup failed: ' + (e && e.message));
    return null;
  }
}

async function limitState(req, user) {
  if (user) {
    const plan = planFor(user.plan);
    const base = {
      authed: true,
      user: { name: user.name, email: user.email, plan: user.plan, planName: plan.name }
    };
    // Admin and owner accounts are exempt from every site-side quota and credit limit.
    if (isAdmin(user) || isOwner(user)) {
      return Object.assign(base, {
        mode: 'unlimited',
        unlimited: true,
        used: null,
        limit: null,
        remaining: null,
        percent: 100
      });
    }
    if (plan.weeklyCredits) {
      const spent = await db.creditsWeek(user.id);
      const limit = plan.weeklyCredits;
      const remaining = Math.max(0, limit - spent);
      return Object.assign(base, {
        mode: 'weekly',
        used: spent,
        limit: limit,
        remaining: remaining,
        percent: Math.round((remaining / limit) * 100)
      });
    }
    const used = await db.usageToday(user.id);
    return Object.assign(base, {
      mode: 'messages',
      used: used,
      limit: plan.dailyMessages,
      remaining: Math.max(0, plan.dailyMessages - used),
      percent: Math.round((Math.max(0, plan.dailyMessages - used) / plan.dailyMessages) * 100)
    });
  }
  const ip = clientIp(req);
  return {
    authed: false,
    user: null,
    used: visitorState(ip).count,
    limit: PER_VISITOR_DAILY,
    remaining: visitorRemaining(ip)
  };
}

// ---- Chat proxy -----------------------------------------------------------
// A small model under load sometimes starts reciting its own instructions
// instead of answering. Catch it and answer again with a short prompt.
function looksLikePromptEcho(text, systemPrompt) {
  if (!text || text.length < 200) return false;
  const src = String(systemPrompt || '');
  if (src.length < 120) return false;
  // Walk the prompt in small steps: a model that derails can pick up any part
  // of it, not just the beginning.
  for (let start = 0; start + 40 <= src.length; start += 40) {
    const piece = src.slice(start, start + 40);
    if (text.indexOf(piece) !== -1) return true;
  }
  return false;
}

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

function wantsHeavy(messages) {
  const last = messages[messages.length - 1];
  const text = last && last.content ? last.content : '';
  const totalChars = messages.reduce((n, m) => n + (m.content ? m.content.length : 0), 0);
  if (text.length > 600 || totalChars > 5000) return true;
  return CODE_RE.test(text);
}

const CODE_RE = /\`\`\`|function\s|class\s|import\s|from\s+\w+\s+import|def\s|const\s|let\s|var\s|=>|<\w+[^>]*>|SELECT\s|#include|npm |pip |git |curl |API|endpoint|schema|SQL|Python|JavaScript|HTML|CSS|בוט|קוד|פונקציה|סקריפט|מימוש|מחלקה|שרת|אפליקציה|פרויקט|דיסקורד|טיקט|מסד נתונים/i;

function chainFor(messages, picked, user) {
  const heavy = wantsHeavy(messages);
  const order = heavy ? ['vega', 'quasar', 'pulsar', 'nebula', 'comet'] : ['vega', 'pulsar', 'nebula', 'quasar', 'comet'];
  const ids = picked ? [picked.id].concat(order.filter((id) => id !== picked.id)) : order;
  return ids
    .map((id) => ENGINES.find((e) => e.id === id))
    .filter((e) => e && engineReady(e) && engineAllowed(e, user));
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

// The picker shows exactly two engines. Both are served by the home machine
// when it is on; the cloud providers are a hidden backup for when it is off.
const PUBLIC_ENGINES = [
  {
    id: 'pulsar',
    name: 'Pulsar 1.0',
    desc: 'המנוע הרגיל — מהיר, בעברית, לכולם',
    minPlan: 'free',
    maxTokens: 4096,
    history: 20,
    cost: 2
  },
  {
    id: 'nova-x',
    name: 'Nova X',
    desc: 'המנוע החזק — חושב לפני שעונה, תשובות ארוכות יותר',
    minPlan: 'plus',
    maxTokens: 8192,
    history: 30,
    cost: 5
  }
];

function publicEngine(id) {
  return PUBLIC_ENGINES.find(function (e) { return e.id === id; }) || PUBLIC_ENGINES[0];
}

function vegaEngine() {
  return ENGINES.find(function (e) { return e.id === 'vega'; });
}

// Every engine that can answer when the home machine is off. Pulsar is in this
// list on purpose: it used to be missing, so a day when the two cloud backups
// were out left the site answering "maintenance" while a working engine sat
// there ready.
function backupEngines() {
  return ['quasar', 'comet', 'pulsar']
    .map(function (id) { return ENGINES.find(function (e) { return e.id === id; }); })
    .filter(function (e) { return e && engineReady(e); });
}

function chainForPublic(pub) {
  const out = [];
  const seen = {};
  const ve = vegaEngine();
  if (ve && engineReady(ve) && vegaInFlight === 0) {
    out.push(Object.assign({}, ve, { profile: pub.id, maxTokens: Math.max(ve.maxTokens || 4096, pub.maxTokens) }));
    seen[ve.id] = true;
  }
  // The picked engine goes first, then the rest as backup. Nova X runs on the
  // heavy engine; Pulsar 1.0 on the fast one.
  const own = ENGINES.find(function (e) { return e.id === (pub.id === 'nova-x' ? 'quasar' : 'pulsar'); });
  if (own && engineReady(own)) {
    out.push(Object.assign({}, own, { profile: pub.id, maxTokens: Math.max(own.maxTokens || 4096, pub.maxTokens) }));
    seen[own.id] = true;
  }
  backupEngines().forEach(function (e) {
    if (seen[e.id]) return;
    seen[e.id] = true;
    out.push(Object.assign({}, e, { profile: pub.id, maxTokens: Math.max(e.maxTokens || 4096, pub.maxTokens) }));
  });
  return out;
}

function publicEngines(user) {
  const local = vegaEngine();
  const localUp = Boolean(local && engineReady(local));
  const backups = backupEngines().length > 0;
  return PUBLIC_ENGINES.map(function (e) {
    return {
      id: e.id,
      name: e.name,
      desc: e.desc,
      available: localUp || backups,
      local: localUp,
      resetAt: (localUp || backups) ? null : null,
      minPlan: e.minPlan,
      minPlanName: planLabelFor(e.minPlan),
      locked: !engineAllowed({ minPlan: e.minPlan }, user)
    };
  });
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

  const user = await currentUser(req);
  const cfg = await settings();
  if (!settingOn(cfg, 'chat', true) && !isAdmin(user)) {
    sendJson(res, 503, { error: 'disabled', message: 'הצ׳אט מושבת לרגע. נסו שוב בעוד כמה דקות.' });
    return;
  }
  const state = await limitState(req, user);
  if (state.remaining !== null && state.remaining !== undefined && state.remaining <= 0) {
    sendJson(res, 429, {
      error: 'rate_limited',
      message: user
        ? 'נגמרה המכסה היומית שלך. היא מתאפסת ב23:59, ואפשר לשדרג בכל רגע.'
        : 'נגמרו ההודעות החינמיות להיום. המכסה מתאפסת ב23:59.',
      remaining: 0,
      upgrade: !user
    });
    return;
  }

  const picked = payload && typeof payload.engine === 'string' ? publicEngine(payload.engine) : null;
  if (picked && !engineAllowed({ minPlan: picked.minPlan }, user)) {
    sendJson(res, 403, {
      error: 'engine_locked',
      message: 'המנוע ' + picked.name + ' זמין בחבילת ' + planLabelFor(picked.minPlan) + '. אפשר להמשיך ב־Pulsar 1.0 או לשדרג.',
      upgrade: true
    });
    return;
  }
  const profile = picked || PUBLIC_ENGINES[0];
  if (!settingOn(cfg, 'engine_pub-' + profile.id, true) && !isAdmin(user)) {
    sendJson(res, 503, {
      error: 'engine_off',
      message: 'המנוע ' + profile.name + ' בהפסקה קצרה. אפשר לנסות את המנוע השני, או לחזור בעוד כמה דקות.'
    });
    return;
  }
  const image = (payload && typeof payload.image === 'string' && /^data:image\/(png|jpe?g|webp|gif);base64,/.test(payload.image) && payload.image.length < 6000000)
    ? payload.image : '';
  let chain = chainForPublic(profile);
  if (image) {
    chain = chain.filter(function (e) { return e.supportsImages; });
    if (!chain.length) {
      const anyImage = ENGINES.some(function (e) { return e.supportsImages && engineReady(e) && engineAllowed(e, user); });
      sendJson(res, 400, {
        error: 'image_not_supported',
        message: picked && !picked.supportsImages
          ? 'המנוע הזה לא קורא תמונות. בחרו מנוע שתומך בתמונות או כתבו את השאלה בטקסט.'
          : (anyImage
            ? 'המנוע שתומך בתמונות לא זמין כרגע. נסו שוב בעוד כמה דקות.'
            : 'המנוע שתומך בתמונות לא זמין כרגע — המכסה שלו נגמרה להיום. אפשר לכתוב את השאלה בטקסט.'),
        upgrade: false
      });
      return;
    }
  }
  if (!chain.length) {
    // Every engine is cooling down. If one comes back within a few seconds,
    // wait for it instead of failing a visitor who is watching the page.
    const waitMs = soonestResetMs();
    if (waitMs > 0 && waitMs <= 25000) {
      await new Promise((resolve) => setTimeout(resolve, waitMs + 500));
      chain = chainForPublic(profile);
      if (image) chain = chain.filter(function (e) { return e.supportsImages; });
    }
  }
  const lastUser = messages[messages.length - 1];
  const lastText = lastUser && lastUser.content ? lastUser.content : '';

  // The home machine answers everything, code included. The cloud engines are
  // only the fallback for when it is off or not answering.

  // A one-line "what is X" does not need a 4,000 token budget; a smaller
  // ceiling keeps a small model from rambling off the rails.
  const shortQuestion = lastText.trim().length > 0 && lastText.trim().length < 90 && !WANTS_CODE.test(lastText);
  if (shortQuestion) {
    chain = chain.map(function (e) { return Object.assign({}, e, { maxTokens: Math.min(e.maxTokens || 4096, 700) }); });
  }
  const chosenEngine = chain[0] || null;
  const cost = profile.cost || 2;
  if ((state.mode === 'credits' || state.mode === 'weekly') && state.remaining < cost) {
    const cheaper = ENGINES.filter(function (e) { return engineReady(e) && (e.cost || 3) <= state.remaining; })
      .sort(function (a, b) { return (a.cost || 3) - (b.cost || 3); })[0];
    sendJson(res, 429, {
      error: 'rate_limited',
      message: cheaper
        ? 'נשארו ' + state.remaining + ' קרדיטים בלבד, והמנוע הזה עולה ' + cost + '. אפשר להמשיך במנוע הקל יותר שעולה ' + (cheaper.cost || 3) + '.'
        : 'נגמרו הקרדיטים היומיים. המכסה מתאפסת ב23:59.',
      remaining: state.remaining,
      percent: state.percent,
      upgrade: true
    });
    return;
  }
  let systemPrompt = buildSystemPrompt(profile.name, profile.id);
  // The picked engine is the one that answers; say so plainly instead of
  // letting the model pick a name out of the list at random.
  if (isIdentityQuestion(lastText)) {
    const names = BRAND.engines.filter(function (e) { return e.live; })
      .map(function (e) { return e.name + ' — ' + e.role; }).join('; ');
    systemPrompt += ' שאלו אותך על הזהות או על המנועים. ענה בשתיים-שלוש שורות ובמבנה הזה בדיוק: "אני ' + BRAND.name + '. באתר רצים שני מנועים: ' + names + '. בסרגל נבחר כרגע ' + profile.name + ', והוא זה שמשיב לך עכשיו." אל תזכיר שום שם אחר, אל תגיד שהשרת מריץ מנוע אחד בלבד, ואל תצרף קישורים או מקורות.';
  }

  // Web search: always when the user pressed the search button, otherwise only
  // for questions that clearly need current information.
  const wantSearch = payload && payload.search === true;
  const searchSources = [];
  const smallTalk = isSmallTalk(lastText);
  const identity = isIdentityQuestion(lastText);
  const trimmed = String(lastText || '').trim();
  const followUp = trimmed.length < 12 || FOLLOW_UP.test(trimmed);
  // The button always wins. Otherwise only a real question that needs current
  // information goes to the web - never identity, small talk or a follow-up.
  const needSearch = wantSearch || (!identity && !smallTalk && !followUp && lastText.length < 400 && SEARCH_HINTS.test(lastText));

  // A question about places is answered from OpenStreetMap, not from the web:
  // real names, real addresses, five of them, each with a map link.
  let placeResults = [];
  let needSearchOverride = false;
  const PLACE_ASK = /(פיצה|סושי|חומוס|שווארמה|בורגר|פלאפל|מסעד|בית קפה|גלידה|מאפייה|לאכול|אוכל|ברים|בר\b|restaurant|pizza|sushi|coffee|cafe|places to eat)/i;
  if (!identity && !smallTalk && PLACE_ASK.test(lastText)) {
    try {
      const found = await placesLib.findPlaces(lastText, 5);
      if (found && found.items && found.items.length) {
        placeResults = found.items;
        const facts = found.items.map(function (p, i) {
          return (i + 1) + '. ' + p.name + (p.kind ? ' (' + p.kind + ')' : '') + (p.address ? ' — ' + p.address : '');
        }).join('\n');
        systemPrompt += ' הנה רשימה אמיתית של מקומות מ-OpenStreetMap באזור שנשאל: ' + facts +
          '. תן בדיוק חמישה מקומות מתוך הרשימה הזו, אחד בכל שורה, עם שם וכתובת. אל תמציא מקומות, שמות או כתובות שלא ברשימה, ואל תמציא דירוגים, ביקורות או מחירים.';
        needSearchOverride = true;
      }
    } catch (e) {
      console.error('[places] ' + (e && e.message));
    }
  }
  if (lastText && needSearch && placeResults.length === 0) {
    try {
      const q = lastText.replace(/\s+/g, ' ').slice(0, 200);
      const results = await webSearch(q);
      const block = searchBlock(results, lastText.slice(0, 120));
      if (block) systemPrompt = systemPrompt + ' ' + block;
      results.slice(0, 6).forEach(function (r) {
        if (r && r.url) searchSources.push({ title: String(r.title || '').slice(0, 160), url: String(r.url), site: String(r.url).replace(/^https?:\/\//, '').split('/')[0] });
      });
      console.log('[search] ' + results.length + ' results for: ' + lastText.slice(0, 60));
    } catch (e) {
      console.error('[search] failed: ' + (e && e.message));
    }
  }
  // Identity and model questions never go to an engine: a small model reads the
  // "don't name models" rule and clams up, and the sentence must name the engine
  // the visitor actually picked. So the server writes this answer itself.
  if (identity && !wantSearch) {
    const named = BRAND.engines.filter(function (e) { return e.live; })
      .map(function (e) { return e.name + ' (' + String(e.role).replace(/\s*—\s*/g, ', ') + ')'; });
    const text = 'אני ' + BRAND.name + ', הבינה המלאכותית של ' + BRAND.name + '.\n\n'
      + 'באתר רצים שני מנועים: ' + named.join(', ') + '.\n\n'
      + 'בסרגל נבחר כרגע ' + profile.name + ', והוא זה שמשיב לך עכשיו.';
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write(': open\n\n');
    for (let i = 0; i < text.length; i += 18) {
      try { res.write('data: ' + JSON.stringify({ t: text.slice(i, i + 18) }) + '\n\n'); } catch (e) { break; }
      await new Promise(function (r) { setTimeout(r, 10); });
    }
    try { res.write('data: [DONE]\n\n'); res.end(); } catch (e) {}
    return;
  }

  if (!chain.length) {
    const waitMs = soonestResetMs();
    const mins = Math.max(1, Math.ceil(waitMs / 60000));
    sendJson(res, 503, {
      error: 'busy',
      message: 'כל המנועים עמוסים כרגע. נסו שוב בעוד ' + mins + ' דקות.'
    });
    return;
  }

  let sendMessages = messages;
  if (image) {
    const lastMsg = messages[messages.length - 1];
    sendMessages = messages.slice(0, -1).concat([{
      role: 'user',
      content: [
        { type: 'text', text: String(lastMsg && lastMsg.content || 'מה יש בתמונה?') },
        { type: 'image_url', image_url: { url: image } }
      ]
    }]);
  }

  const controller = new AbortController();
  // A long answer from the home machine is slow: a 500-word Hebrew article on a
  // 3060 can pass two minutes, and cutting it there looks like a broken site.
  const localInChain = chain.some(function (e) { return e.id === 'vega'; });
  const timeout = setTimeout(() => controller.abort(), localInChain ? 300000 : 120000);
  req.on('close', () => controller.abort());

  let upstream = null;
  let engine = null;
  let lastStatus = 0;

  // A cold home engine can spend a while loading its model before the first
  // token. Send the headers now and a comment every few seconds, so the browser
  // keeps the connection open and the page can say "working" instead of dying.
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.write(': open\n\n');
  const ping = setInterval(function () { try { res.write(': ping\n\n'); } catch (e) {} }, 5000);
  const chatStartedAt = Date.now();

  for (const candidate of chain) {
    // Two attempts per engine: a provider 5xx or a dropped connection is often
    // transient, and a visitor should not see a failure for one bad round trip.
    // One attempt for the home machine: a sleeping PC or a dead tunnel will not
    // fix itself in the next 25 seconds, and the visitor should reach a cloud
    // engine quickly instead of watching a cursor.
    const maxAttempts = candidate.id === 'vega' ? 1 : 2;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        // Give each engine about 18 seconds to start answering, then move on.
        const attemptCtrl = new AbortController();
        const relay = function () { try { attemptCtrl.abort(); } catch (e) {} };
        controller.signal.addEventListener('abort', relay);
        const isLocal = candidate.id === 'vega';
        // A stalled engine must never hold a visitor for a minute and a half.
        // The home machine gets a little longer than the cloud because a cold
        // model can take a moment to load, but not 90 seconds.
        // A cold model on a 3060 needs tens of seconds to load before it writes
        // anything. Cutting that at 25 seconds is what made a working machine
        // look broken.
        const waitMs = isLocal
          ? Number(process.env.LOCAL_FIRST_BYTE_MS || 30000)
          : Number(process.env.ENGINE_FIRST_BYTE_MS || 12000);
        const firstByte = setTimeout(relay, waitMs);
        const attemptAt = Date.now();
        let r;
        if (candidate.id === 'vega') vegaInFlight += 1;
        try {
          r = await callEngine(candidate, sendMessages.slice(-(profile.history || 20)), attemptCtrl.signal, systemPrompt);
        } finally {
          if (candidate.id === 'vega') vegaInFlight = Math.max(0, vegaInFlight - 1);
          clearTimeout(firstByte);
          controller.signal.removeEventListener('abort', relay);
        }
        const tookMs = Date.now() - attemptAt;
        if (candidate.id === 'vega') {
          VEGA_LAST.at = Date.now();
          VEGA_LAST.firstMs = tookMs;
          VEGA_LAST.ok = Boolean(r.ok);
          VEGA_LAST.note = r.ok ? '' : 'http ' + r.status;
        }
        console.log('[engine] ' + candidate.id + ' answered in ' + tookMs + 'ms' + (r.ok ? '' : ' (status ' + r.status + ')'));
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
        if (r.status === 429) coolDown(candidate, 60 * 1000);
        else if (r.status >= 500) coolDown(candidate, 45 * 1000);
        else if (r.status >= 400) coolDown(candidate, 2 * 60 * 1000);
        console.error('engine ' + candidate.id + ' responded ' + r.status +
          (attempt === 0 ? ' (retrying once)' : '') + (detail ? ': ' + String(detail).slice(0, 200) : ''));
        if (r.status >= 500 && attempt === 0) {
          await new Promise((resolve) => setTimeout(resolve, 800));
          continue;
        }
      } catch (e) {
        if (controller.signal.aborted) break;
        coolDown(candidate, candidate.id === 'vega' ? 8 * 1000 : 60 * 1000);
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
    clearInterval(ping);
    const busy = lastStatus === 429;
    if (chain.some(function (e) { return e.id === 'vega'; })) {
      VEGA_LAST.at = Date.now();
      VEGA_LAST.ok = false;
      VEGA_LAST.note = 'no answer within ' + Math.round(Number(process.env.LOCAL_FIRST_BYTE_MS || 90000) / 1000) + 's';
    }
    try {
      res.write('data: ' + JSON.stringify({
        error: busy ? 'rate_limited' : 'upstream_error',
        message: busy
          ? 'המכסה היומית נגמרה או שהשירות עמוס. נסו שוב מאוחר יותר.'
          : 'המנוע לא הספיק לענות. נסו שוב בעוד רגע.'
      }) + '\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
    } catch (e) {}
    return;
  }

  if (user && !isAdmin(user)) {
    try {
      if (state.mode === 'credits') {
        await db.addCredits(user.id, cost);
      } else {
        await db.addUsage(user.id);
      }
    } catch (e) {
      console.error('[usage] could not record: ' + (e && e.message));
    }
  } else {
    visitorState(ip).count += 1;
  }
  engineState(engine.id).count += 1;
  console.log('answer served by ' + engine.id + ' (' + engine.tier + ')' + (user ? ' user ' + user.id : ' guest'));

  if (engine && engine.id === 'vega') { VEGA_LAST.totalMs = Date.now() - chatStartedAt; }
  if (searchSources.length) {
    try { res.write('data: ' + JSON.stringify({ sources: searchSources }) + '\n\n'); } catch (e) {}
  }
  if (placeResults.length) {
    try { res.write('data: ' + JSON.stringify({ places: placeResults }) + '\n\n'); } catch (e) {}
  }

  // Chinese/Japanese/Korean characters have no place in a Hebrew answer, but
  // they are legitimate in code and in a translation the user asked for. Those
  // two cases are left alone: the filter is simply not created for them.
  const CJK_ANY = /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/;
  const wantsTranslation = CJK_ANY.test(lastText) || /תרג[ום]|translat/i.test(lastText);
  let scriptFilter = wantsTranslation ? null : makeScriptFilter();

  const MAX_CONTINUE = Number(process.env.MAX_CONTINUE_ROUNDS || 4);
  const MAX_TOTAL_CHARS = Number(process.env.MAX_ANSWER_CHARS || 60000);
  const CONTINUE_NUDGE = 'המשך את התשובה מהנקודה המדויקת שבה נעצרת, גם אם היא נקטעה באמצע שורה או באמצע קוד. אל תחזור על מה שכבר נכתב, אל תפתח בהקדמה ואל תסכם. פשוט תמשיך מאותה שורה.';

  let produced = '';
  let rounds = 0;
  let current = upstream;
  let stopped = false;
  let capHit = false;

  try {
    while (true) {
      const reader = current.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let finishReason = null;
      // If the engine goes silent mid-answer there is nothing to wait for: cut
      // it loose and tell the visitor plainly instead of leaving the page
      // spinning until the two minute cap.
      // A long code block can pause the upstream for a while, especially when the
      // home machine is also loading the model. Two minutes of true silence is a
      // real stall; one minute was cutting healthy answers in half.
      const idleMs = Number(process.env.STREAM_IDLE_MS || (current && current.id === 'vega' ? 120000 : 90000));
      let stalled = false;
      let idleTimer = setTimeout(function () { stalled = true; try { reader.cancel(); } catch (e) {} }, idleMs);
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          clearTimeout(idleTimer);
          idleTimer = setTimeout(function () { stalled = true; try { reader.cancel(); } catch (e) {} }, idleMs);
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
              produced += delta.content;
              const shown = scriptFilter ? scriptFilter.push(delta.content) : delta.content;
              if (shown) res.write('data: ' + JSON.stringify({ t: shown }) + '\n\n');
            }
          }
        }
      } catch (e) {
        // client closed or the upstream stream broke: keep whatever arrived
        stopped = true;
      }
      clearTimeout(idleTimer);

      // Silence with nothing to show is not an answer: say so, and let the page
      // offer a retry instead of spinning.
      if (stalled && !produced) {
        try {
          res.write('data: ' + JSON.stringify({ error: 'stalled', message: 'המנוע לא ענה בזמן. נסו שוב, או בחרו מנוע אחר.' }) + '\n\n');
        } catch (_) {}
        break;
      }

      if (stopped) break;
      // Half an answer that went quiet is not the end of the answer. Ask the
      // engine to carry on from where it stopped instead of losing the text.
      const cutShort = finishReason === 'length' || stalled;
      if (!cutShort) break;
      if (controller.signal.aborted) break;
      if (rounds >= MAX_CONTINUE || produced.length >= MAX_TOTAL_CHARS) {
        capHit = true;
        break;
      }

      // The engine stopped because it ran out of output room, not because the
      // answer was done. Ask the same engine to carry on from the last line and
      // keep streaming into the same reply, so nobody has to type "continue".
      const followUp = messages.concat([
        { role: 'assistant', content: produced.slice(-12000) },
        { role: 'user', content: CONTINUE_NUDGE }
      ]);
      let next = null;
      try {
        next = await callEngine(engine, followUp, controller.signal, systemPrompt);
      } catch (e) {
        next = null;
      }
      if (!next || !next.ok) {
        // The engine would not carry on. Say it plainly and keep the text that
        // did arrive, so a continuation can be asked for.
        try { res.write('data: ' + JSON.stringify({ t: '\n\n(התשובה נקטעה כאן. כתוב ״המשך״ ואמשיך מאותה נקודה.)' }) + '\n\n'); } catch (_) {}
        break;
      }
      rounds += 1;
      current = next;
      if (produced && !/\s$/.test(produced)) {
        produced += '\n';
        try { res.write('data: ' + JSON.stringify({ t: '\n' }) + '\n\n'); } catch (_) {}
      }
    }
  } finally {
    clearTimeout(timeout);
    clearInterval(ping);
    if (capHit) {
      try {
        res.write('data: ' + JSON.stringify({ t: '\n\n(התשובה ארוכה מאוד. כתוב ״המשך״ ואמשיך מאותה נקודה.)' }) + '\n\n');
      } catch (_) {}
    }
    if (scriptFilter) {
      const rest = scriptFilter.end();
      if (rest) { try { res.write('data: ' + JSON.stringify({ t: rest }) + '\n\n'); } catch (_) {} }
    }
    if (looksLikePromptEcho(produced, systemPrompt)) {
      console.error('[echo] the engine recited the prompt; answering again plainly');
      try { res.write('data: ' + JSON.stringify({ reset: true }) + '\n\n'); } catch (_) {}
      try {
        const plain = 'אתה ' + BRAND.name + '. ענה בעברית, בקצרה ולעניין, בלי לשחזר הוראות.';
        const again = await callEngine(engine, sendMessages.slice(-2), controller.signal, plain);
        if (again && again.ok && again.body) {
          const rd = again.body.getReader();
          const dec = new TextDecoder();
          let buf = '';
          let salvage = '';
          while (true) {
            const { done, value } = await rd.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            const lines = buf.split('\n');
            buf = lines.pop() || '';
            for (const line of lines) {
              const t = line.trim();
              if (!t.startsWith('data:')) continue;
              const d = t.slice(5).trim();
              if (!d || d === '[DONE]') continue;
              try {
                const j = JSON.parse(d);
                const ch = j && j.choices && j.choices[0] && j.choices[0].delta;
                if (ch && ch.content) {
                  salvage += ch.content;
                  const shown = scriptFilter ? scriptFilter.push(ch.content) : ch.content;
                  if (shown) res.write('data: ' + JSON.stringify({ t: shown }) + '\n\n');
                }
              } catch (e) {}
            }
          }
          console.log('[echo] retry produced ' + salvage.length + ' chars');
        }
      } catch (e) {
        console.error('[echo] retry failed: ' + (e && e.message));
      }
    }
    try { res.write('data: [DONE]\n\n'); } catch (_) {}
    res.end();
  }
}

// ---- Auth endpoints -------------------------------------------------------
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

async function readJson(req) {
  const raw = await readBody(req, 64 * 1024);
  try {
    return JSON.parse(raw || '{}');
  } catch (e) {
    return null;
  }
}

async function handleSignup(req, res) {
  const ip = clientIp(req);
  const cfg = await settings();
  if (!settingOn(cfg, 'signups', true)) {
    sendJson(res, 503, { error: 'disabled', message: 'ההרשמה סגורה כרגע. נסו שוב מאוחר יותר.' });
    return;
  }
  if (authRateLimited(ip)) {
    sendJson(res, 429, { error: 'too_many', message: 'יותר מדי ניסיונות. נסו שוב בעוד רבע שעה.' });
    return;
  }
  const body = await readJson(req);
  if (!body) {
    sendJson(res, 400, { error: 'bad_request', message: 'בקשה לא תקינה.' });
    return;
  }
  const name = String(body.name || '').trim().slice(0, 60);
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');

  if (name.length < 2) {
    sendJson(res, 400, { error: 'bad_name', message: 'צריך שם של שני תווים לפחות.' });
    return;
  }
  if (!EMAIL_RE.test(email) || email.length > 160) {
    sendJson(res, 400, { error: 'bad_email', message: 'כתובת האימייל לא נראית תקינה.' });
    return;
  }
  if (password.length < 8) {
    sendJson(res, 400, { error: 'bad_password', message: 'הסיסמה צריכה להיות באורך 8 תווים לפחות.' });
    return;
  }
  if (password.length > 200) {
    sendJson(res, 400, { error: 'bad_password', message: 'הסיסמה ארוכה מדי.' });
    return;
  }

  noteAuthAttempt(ip);

  try {
    const existing = await db.userByEmail(email);
    if (existing) {
      sendJson(res, 409, { error: 'exists', message: 'כבר יש חשבון עם האימייל הזה. אפשר להתחבר.' });
      return;
    }
    const user = await db.createUser({ name: name, email: email, hash: hashPassword(password) });
    const token = newToken();
    await db.createSession(user.id, token, new Date(Date.now() + SESSION_TTL_MS));
    await db.touchLogin(user.id);
    res.setHeader('Set-Cookie', sessionCookie(token, Math.floor(SESSION_TTL_MS / 1000)));
    sendJson(res, 200, { user: user, plan: planFor(user.plan) });
  } catch (e) {
    console.error('[auth] signup failed: ' + (e && e.message));
    sendJson(res, 500, { error: 'server_error', message: 'לא הצלחנו לפתוח את החשבון. נסו שוב.' });
  }
}

async function handleLogin(req, res) {
  const ip = clientIp(req);
  if (authRateLimited(ip)) {
    sendJson(res, 429, { error: 'too_many', message: 'יותר מדי ניסיונות. נסו שוב בעוד רבע שעה.' });
    return;
  }
  const body = await readJson(req);
  if (!body) {
    sendJson(res, 400, { error: 'bad_request', message: 'בקשה לא תקינה.' });
    return;
  }
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  if (!email || !password) {
    sendJson(res, 400, { error: 'bad_request', message: 'צריך אימייל וסיסמה.' });
    return;
  }

  noteAuthAttempt(ip);

  try {
    const row = await db.userByEmail(email);
    if (!row || !verifyPassword(password, row.pass_hash)) {
      sendJson(res, 401, { error: 'invalid', message: 'האימייל או הסיסמה לא נכונים.' });
      return;
    }
    const user = normalUser(row);
    const token = newToken();
    await db.createSession(user.id, token, new Date(Date.now() + SESSION_TTL_MS));
    await db.touchLogin(user.id);
    res.setHeader('Set-Cookie', sessionCookie(token, Math.floor(SESSION_TTL_MS / 1000)));
    sendJson(res, 200, { user: user, plan: planFor(user.plan) });
  } catch (e) {
    console.error('[auth] login failed: ' + (e && e.message));
    sendJson(res, 500, { error: 'server_error', message: 'לא הצלחנו להתחבר. נסו שוב.' });
  }
}

// ---- Google sign-in -------------------------------------------------------
// The browser hands us a signed ID token; we check the signature against
// Google's published keys and the claims before trusting anything in it.
let googleCertCache = { at: 0, keys: [] };

async function googleCerts() {
  if (googleCertCache.keys.length && Date.now() - googleCertCache.at < 60 * 60 * 1000) return googleCertCache.keys;
  const r = await fetch(GOOGLE_CERTS_URL);
  if (!r.ok) throw new Error('certs ' + r.status);
  const body = await r.json();
  const keys = Array.isArray(body && body.keys) ? body.keys : [];
  if (!keys.length) throw new Error('no certs');
  googleCertCache = { at: Date.now(), keys: keys };
  return keys;
}

async function verifyGoogleToken(idToken) {
  const parts = String(idToken || '').split('.');
  if (parts.length !== 3) throw new Error('malformed token');
  const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  if (header.alg !== 'RS256') throw new Error('bad alg');
  const keys = await googleCerts();
  const jwk = keys.filter(function (k) { return k.kid === header.kid; })[0];
  if (!jwk) throw new Error('unknown key');
  const pub = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  const ok = crypto.verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]), pub, Buffer.from(parts[2], 'base64url'));
  if (!ok) throw new Error('bad signature');
  if (GOOGLE_ISSUERS.indexOf(String(payload.iss)) === -1) throw new Error('bad issuer');
  if (String(payload.aud) !== GOOGLE_CLIENT_ID) throw new Error('bad audience');
  if (!payload.exp || Number(payload.exp) * 1000 < Date.now() - 5000) throw new Error('expired');
  if (payload.email_verified !== true && payload.email_verified !== 'true') throw new Error('email not verified');
  return payload;
}

async function handleGoogleAuth(req, res) {
  const ip = clientIp(req);
  if (authRateLimited(ip)) {
    sendJson(res, 429, { error: 'too_many', message: 'יותר מדי ניסיונות. נסו שוב בעוד רבע שעה.' });
    return;
  }
  const body = await readJson(req);
  const credential = String((body && body.credential) || '');
  if (!credential) {
    sendJson(res, 400, { error: 'bad_request', message: 'חסר אישור התחברות מ-Google.' });
    return;
  }
  noteAuthAttempt(ip);

  let payload;
  try {
    payload = await verifyGoogleToken(credential);
  } catch (e) {
    console.error('[google] token rejected: ' + (e && e.message));
    sendJson(res, 401, { error: 'invalid', message: 'ההתחברות עם Google לא אושרה. נסו שוב.' });
    return;
  }

  try {
    const result = await signInWithGoogleProfile(payload, res);
    if (result.error === 'bad_request') {
      sendJson(res, 400, { error: 'bad_request', message: 'לא התקבל אימייל תקין מ-Google.' });
      return;
    }
    if (result.error === 'disabled') {
      sendJson(res, 503, { error: 'disabled', message: 'ההרשמה סגורה כרגע. נסו שוב מאוחר יותר.' });
      return;
    }
    sendJson(res, 200, { user: result.user, plan: result.plan });
  } catch (e) {
    console.error('[google] sign-in failed: ' + (e && e.message));
    sendJson(res, 500, { error: 'server_error', message: 'לא הצלחנו להתחבר עם Google. נסו שוב.' });
  }
}

// One place that turns a verified Google profile into a signed-in session.
async function signInWithGoogleProfile(payload, res) {
  const sub = String(payload.sub || '');
  const email = String(payload.email || '').trim().toLowerCase();
  if (!sub || !EMAIL_RE.test(email) || email.length > 160) return { error: 'bad_request' };
  let row = await db.userByGoogle(sub);
  if (!row) {
    const existing = await db.userByEmail(email);
    if (existing) {
      // A Google sign-in for an email that already has an account takes it over:
      // the old password stops working and every old session ends. The account
      // itself keeps its plan, its history and its admin rights.
      await db.attachGoogle(existing.id, sub);
      await db.dropSessions(existing.id);
      row = existing;
    } else {
      const cfg = await settings();
      if (!settingOn(cfg, 'signups', true)) return { error: 'disabled' };
      const name = String(payload.name || email.split('@')[0] || 'משתמש').trim().slice(0, 60);
      row = await db.createUser({ name: name, email: email, hash: 'google$', googleSub: sub });
    }
  }
  const user = normalUser(row);
  const token = newToken();
  await db.createSession(user.id, token, new Date(Date.now() + SESSION_TTL_MS));
  await db.touchLogin(user.id);
  res.setHeader('Set-Cookie', sessionCookie(token, Math.floor(SESSION_TTL_MS / 1000)));
  return { user: user, plan: planFor(user.plan) };
}

function redirectWithCookie(res, location, cookie) {
  const headers = { Location: location, 'Cache-Control': 'no-store' };
  if (cookie) headers['Set-Cookie'] = cookie;
  res.writeHead(302, headers);
  res.end();
}

async function handleLogout(req, res) {
  const cookies = parseCookies(req);
  const token = cookies[SESSION_COOKIE];
  if (token) {
    try {
      await db.deleteSession(token);
    } catch (e) { /* ignore */ }
  }
  res.setHeader('Set-Cookie', sessionCookie('', 0));
  sendJson(res, 200, { ok: true });
}

async function handleCheckout(req, res) {
  const user = await currentUser(req);
  if (!user) {
    sendJson(res, 401, { error: 'auth_required', message: 'צריך להתחבר כדי לבחור תוכנית בתשלום.' });
    return;
  }
  const body = await readJson(req);
  const planId = body && typeof body.plan === 'string' ? body.plan : '';
  const plan = PLANS[planId];
  if (!plan || plan.id === 'free') {
    sendJson(res, 400, { error: 'bad_plan', message: 'התוכנית הזו לא קיימת.' });
    return;
  }
  try {
    const cycle = body && body.cycle === 'year' ? 'annual' : 'monthly';
    const promo = String((body && body.promo) || '').trim().toUpperCase().slice(0, 24);
    await db.addPlanRequest(user.id, plan.id, promo ? cycle + ' promo:' + promo : cycle);
  } catch (e) {
    console.error('[plans] request not saved: ' + (e && e.message));
  }
  sendJson(res, 200, {
    status: 'pending_processor',
    plan: plan.id,
    message: promo
      ? 'הבקשה נרשמה עם קוד המבצע ' + promo + '. חיבור התשלום עוד לא פעיל, אז לא חויבת בכלום.'
      : 'הבקשה נרשמה. חיבור התשלום עוד לא פעיל, אז לא חויבת בכלום.'
  });
}

// ---- Admin API ------------------------------------------------------------
async function handleAdmin(req, res, pathOnly) {
  const user = await currentUser(req);
  // Machine auth for the publish endpoint only: Bearer <GITHUB_TOKEN>.
  const ghTokTop = process.env.GITHUB_TOKEN || '';
  const bearerTop = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const machineOk = Boolean(ghTokTop) && bearerTop === ghTokTop && pathOnly === '/api/admin/publish';
  if (!isAdmin(user) && !machineOk) {
    sendJson(res, 403, { error: 'forbidden', message: 'אין הרשאה.' });
    return;
  }

  if (pathOnly === '/api/admin/overview' && req.method === 'GET') {
    const cfg = await settings();
    let users = [];
    try { users = await db.listUsers(200); } catch (e) { users = []; }
    let promos = [];
    try { promos = await db.listPromos(); } catch (e) { promos = []; }
    let gifts = [];
    try { gifts = await db.listGifts(); } catch (e) { gifts = []; }
    sendJson(res, 200, {
      admin: user.email,
      storage: db.mode,
      users: users,
      promos: promos,
      gifts: gifts,
      // The panel shows the product's two engines, not the plumbing behind them:
      // both are served by the home machine, the cloud providers are the quiet backup.
      engines: PUBLIC_ENGINES.map((p) => {
        const chain = chainForPublic(p);
        const local = vegaEngine();
        const localUp = Boolean(local && engineReady(local));
        let remaining = 0;
        let limit = 0;
        backupEngines().forEach((e) => {
          const l = Number(e.dailyLimit) || 0;
          if (l <= 0) return;
          limit += l;
          const r = engineRemaining(e);
          remaining += Number.isFinite(r) ? r : l;
        });
        return {
          id: 'pub-' + p.id,
          name: p.name,
          desc: p.desc,
          plan: planLabelFor(p.minPlan),
          configured: localUp || chain.length > 0,
          local: localUp,
          on: cfg['engine_pub-' + p.id] !== 'off',
          remaining: limit > 0 ? remaining : null,
          limit: limit,
          cooling: false
        };
      }),
      switches: {
        chat: cfg.chat !== 'off',
        signups: cfg.signups !== 'off'
      },
      plans: publicPlans(),
      site: SITE_NAME
    });
    return;
  }

  if (pathOnly === '/api/admin/switch' && req.method === 'POST') {
    const body = await readJson(req);
    const key = String((body && body.key) || '');
    const on = Boolean(body && body.on);
    const allowed = ['chat', 'signups'].concat(PUBLIC_ENGINES.map((p) => 'engine_pub-' + p.id));
    if (allowed.indexOf(key) === -1) {
      sendJson(res, 400, { error: 'bad_key', message: 'מתג לא מוכר.' });
      return;
    }
    await db.setSetting(key, on ? 'on' : 'off');
    settingsCache.at = 0;
    console.log('[admin] switch ' + key + ' -> ' + (on ? 'on' : 'off') + ' by ' + user.email);
    sendJson(res, 200, { ok: true, key: key, on: on });
    return;
  }

  if (pathOnly === '/api/admin/user' && req.method === 'POST') {
    const body = await readJson(req);
    const id = Number(body && body.id);
    const action = String((body && body.action) || '');
    if (!id || !action) {
      sendJson(res, 400, { error: 'bad_request', message: 'צריך משתמש ופעולה.' });
      return;
    }
    if (action === 'plan') {
      const planId = String(body.plan || '');
      if (!PLANS[planId]) {
        sendJson(res, 400, { error: 'bad_plan', message: 'חבילה לא קיימת.' });
        return;
      }
      await db.setUserPlan(id, planId);
    } else if (action === 'reset') {
      await db.resetUsage(id);
    } else if (action === 'delete') {
      await db.deleteUser(id);
    } else {
      sendJson(res, 400, { error: 'bad_action', message: 'פעולה לא מוכרת.' });
      return;
    }
    console.log('[admin] user ' + id + ' ' + action + ' by ' + user.email);
    sendJson(res, 200, { ok: true });
    return;
  }

  if (pathOnly === '/api/admin/vega-package' && req.method === 'GET') {
    const token = process.env.VEGA_TOKEN || '';
    if (!token) {
      sendJson(res, 503, { error: 'not_configured', message: 'טוקן ההרשמה של Vega לא מוגדר בשרת.' });
      return;
    }
    try {
      const tpl = fs.readFileSync(path.join(PUBLIC_DIR, 'vega', 'install-vega.template.bat'), 'utf8');
      const body = tpl.split('__VEGA_TOKEN__').join(token).replace(/\r?\n/g, '\r\n');
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename="install-vega.bat"',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      });
      res.end(body);
    } catch (e) {
      sendJson(res, 500, { error: 'template_missing', message: 'קובץ ההתקנה לא נמצא.' });
    }
    return;
  }

  if (pathOnly === '/api/admin/publish' && req.method === 'POST') {
    const ghToken = process.env.GITHUB_TOKEN || '';
    const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const machineOk = Boolean(ghToken) && bearer === ghToken;
    if (!machineOk) {
      const pubUser = await currentUser(req);
      if (!isAdmin(pubUser)) {
        sendJson(res, 403, { error: 'forbidden', message: 'אין הרשאה לפרסם.' });
        return;
      }
    }
    const repo = process.env.GITHUB_REPO || 'RoeiShamai/novaxai';
    const branch = process.env.GITHUB_BRANCH || 'main';
    if (!ghToken) {
      sendJson(res, 503, { error: 'not_configured', message: 'פרסום לגיטהאב עוד לא הופעל.' });
      return;
    }
    const body = await readJson(req);
    const files = Array.isArray(body && body.files) ? body.files : [];
    if (!files.length) {
      sendJson(res, 400, { error: 'bad_request', message: 'צריך רשימת קבצים.' });
      return;
    }
    const message = String((body && body.message) || 'publish from NovaxAI').slice(0, 200);
    const results = [];
    for (const f of files) {
      const p = String((f && f.path) || '').replace(/^\/+/, '');
      const content = f && typeof f.content === 'string' ? f.content : '';
      if (!p || p.indexOf('..') !== -1) { results.push({ path: p, ok: false, error: 'bad_path' }); continue; }
      const api = 'https://api.github.com/repos/' + repo + '/contents/' + p;
      const headers = {
        Authorization: 'Bearer ' + ghToken,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'novaxai-server',
        'Content-Type': 'application/json'
      };
      try {
        let sha = null;
        const head = await fetch(api + '?ref=' + encodeURIComponent(branch), { headers });
        if (head.ok) {
          const meta = await head.json();
          sha = meta && meta.sha ? meta.sha : null;
        }
        const payload = {
          message: message,
          content: Buffer.from(content, 'utf8').toString('base64'),
          branch: branch
        };
        if (sha) payload.sha = sha;
        const put = await fetch(api, { method: 'PUT', headers, body: JSON.stringify(payload) });
        const out = await put.json().catch(function () { return {}; });
        results.push({ path: p, ok: put.ok, status: put.status, sha: out && out.content ? out.content.sha : null, error: put.ok ? null : (out && out.message) || 'failed' });
      } catch (e) {
        results.push({ path: p, ok: false, error: String((e && e.message) || e) });
      }
    }
    const failed = results.filter(function (r) { return !r.ok; });
    console.log('[publish] ' + (results.length - failed.length) + '/' + results.length + ' files');
    sendJson(res, failed.length ? 207 : 200, { ok: failed.length === 0, results: results });
    return;
  }

  if (pathOnly === '/api/admin/promos' && req.method === 'POST') {
    const body = await readJson(req);
    const code = String((body && body.code) || '').trim().toUpperCase();
    const percentOff = Number(body && body.percentOff);
    if (!/^[A-Z0-9-]{3,24}$/.test(code)) {
      sendJson(res, 400, { error: 'bad_code', message: 'קוד חייב להיות 3 עד 24 תווים באנגלית או ספרות.' });
      return;
    }
    if (!(percentOff >= 1 && percentOff <= 100)) {
      sendJson(res, 400, { error: 'bad_percent', message: 'הנחה בין 1 ל-100 אחוז.' });
      return;
    }
    try {
      const promo = await db.createPromo({
        code: code,
        percentOff: percentOff,
        plan: body && PLANS[body.plan] ? body.plan : null,
        maxUses: Number(body && body.maxUses) || 0
      });
      console.log('[admin] promo ' + code + ' created by ' + user.email);
      sendJson(res, 200, { ok: true, promo: promo });
    } catch (e) {
      sendJson(res, 400, { error: 'exists', message: 'קוד כזה כבר קיים.' });
    }
    return;
  }

  if (pathOnly === '/api/admin/promos/toggle' && req.method === 'POST') {
    const body = await readJson(req);
    await db.togglePromo(Number(body && body.id), Boolean(body && body.active));
    sendJson(res, 200, { ok: true });
    return;
  }

  if (pathOnly === '/api/admin/gifts' && req.method === 'POST') {
    const body = await readJson(req);
    const plan = PLANS[body && body.plan] && body.plan !== 'free' ? body.plan : '';
    const days = Math.max(1, Math.min(3650, Number(body && body.days) || 30));
    const count = Math.max(1, Math.min(50, Number(body && body.count) || 1));
    const maxUses = Math.max(1, Math.min(1000, Number(body && body.maxUses) || 1));
    if (!plan) { sendJson(res, 400, { error: 'bad_plan', message: 'צריך לבחור חבילה.' }); return; }
    const rows = [];
    for (let i = 0; i < count; i++) rows.push({ code: giftCode(), plan: plan, days: days, maxUses: maxUses });
    const created = await db.createGifts(rows);
    console.log('[admin] ' + count + ' gift codes for ' + plan + ' by ' + user.email);
    sendJson(res, 200, { ok: true, gifts: created });
    return;
  }

  if (pathOnly === '/api/admin/gifts/toggle' && req.method === 'POST') {
    const body = await readJson(req);
    await db.toggleGift(Number(body && body.id), Boolean(body && body.active));
    sendJson(res, 200, { ok: true });
    return;
  }

  sendJson(res, 404, { error: 'not_found' });
}

// ---- Request routing ------------------------------------------------------
async function handle(req, res) {
  const url = req.url || '/';
  const pathOnly = url.split('?')[0];

  // Google sign-in through a normal redirect, so the site can use its own
  // button instead of Google's widget: /auth/google/start sends the browser to
  // Google, and Google posts the signed token back to the callback below.
  if (pathOnly === '/auth/google/start' && req.method === 'GET') {
    const state = newToken();
    // Google requires a nonce with the id_token response; it is checked on the
    // way back so a token minted for another request cannot be replayed here.
    const nonce = newToken();
    const base = 'https://' + String(req.headers.host || 'novaxai-c7ak.onrender.com');
    const params = new URLSearchParams({
      client_id: GOOGLE_CLIENT_ID,
      redirect_uri: base + '/auth/google/callback',
      response_type: 'id_token',
      response_mode: 'form_post',
      scope: 'openid email profile',
      state: state,
      nonce: nonce,
      prompt: 'select_account'
    });
    // Google posts the token back to this site from google.com, which is a
    // cross-site POST. A Lax cookie is not sent on that request, so the state
    // check failed on every phone and the sign-in ended as "not completed".
    // None + Secure is what a cross-site POST needs; on a plain-http local run
    // it would be rejected, so there Lax stays.
    const stateSameSite = COOKIE_SECURE ? 'None; Secure' : 'Lax';
    redirectWithCookie(res, 'https://accounts.google.com/o/oauth2/v2/auth?' + params.toString(),
      'nx_gstate=' + state + '.' + nonce + '; Path=/; Max-Age=600; HttpOnly; SameSite=' + stateSameSite);
    return;
  }

  if (pathOnly === '/auth/google/callback' && req.method === 'POST') {
    let raw = '';
    try { raw = await readBody(req, 200 * 1024); } catch (e) { raw = ''; }
    const form = new URLSearchParams(raw);
    const cookieRaw = String(parseCookies(req).nx_gstate || '');
    const cookieParts = cookieRaw.split('.');
    const cookieState = cookieParts[0] || '';
    const cookieNonce = cookieParts[1] || '';
    const clearState = 'nx_gstate=; Path=/; Max-Age=0; HttpOnly; SameSite=' + (COOKIE_SECURE ? 'None; Secure' : 'Lax');
    if (!form.get('id_token') || !cookieState || String(form.get('state') || '') !== cookieState) {
      console.error('[google] state check failed: token=' + Boolean(form.get('id_token')) + ' cookie=' + Boolean(cookieState) + ' stateMatch=' + (String(form.get('state') || '') === cookieState));
      redirectWithCookie(res, '/login?error=1&r=state', clearState);
      return;
    }
    let payload;
    try {
      payload = await verifyGoogleToken(String(form.get('id_token')));
      if (!cookieNonce || String(payload.nonce || '') !== cookieNonce) throw new Error('nonce mismatch');
    } catch (e) {
      console.error('[google] callback token rejected: ' + (e && e.message));
      redirectWithCookie(res, '/login?error=1&r=token', clearState);
      return;
    }
    let result;
    try {
      result = await signInWithGoogleProfile(payload, res);
    } catch (e) {
      console.error('[google] callback failed: ' + (e && e.message));
      redirectWithCookie(res, '/login?error=1&r=signin', clearState);
      return;
    }
    if (result.error) {
      redirectWithCookie(res, '/login?error=1&r=signin', clearState);
      return;
    }
    const session = res.getHeader('Set-Cookie');
    // Two cookies must go out as two Set-Cookie headers. Joined with a comma
    // they are one malformed header, and Safari drops the session with it.
    res.setHeader('Set-Cookie', session ? [String(session), clearState] : [clearState]);
    res.writeHead(302, { Location: '/app', 'Cache-Control': 'no-store' });
    res.end();
    return;
  }

  if (pathOnly === '/api/vega/register' && req.method === 'POST') {
    if (!VEGA_TOKEN) {
      sendJson(res, 503, { error: 'not_configured', message: 'רישום מנוע הבית עוד לא הופעל.' });
      return;
    }
    let body = null;
    try { body = await readJson(req); } catch (e) { body = null; }
    if (String((body && body.token) || '') !== VEGA_TOKEN) {
      sendJson(res, 401, { error: 'bad_token', message: 'אסימון שגוי.' });
      return;
    }
    const url = applyVegaUrl(body && body.url, body && body.model, body && body.key);
    if (!url) {
      sendJson(res, 400, { error: 'bad_url', message: 'צריך כתובת http או https תקינה.' });
      return;
    }
    try { await db.setSetting('vega_url', url); settingsCache.at = 0; } catch (e) {}
    if (body && body.model) { try { await db.setSetting('vega_model', String(body.model)); } catch (e) {} }
    if (body && body.key) { try { await db.setSetting('vega_key', String(body.key)); } catch (e) {} }
    console.log('[vega] registered ' + url);
    sendJson(res, 200, { ok: true, url: url });
    return;
  }

  // The Vega runner is the long-running loop on the owner's machine. It carries
  // no secrets (the setup key lives in that machine's config.json), so it can be
  // served openly and repaired in place without redoing the big downloads.
  if (pathOnly === '/api/vega/runner' && req.method === 'GET') {
    try {
      const body = fs.readFileSync(path.join(PUBLIC_DIR, 'vega', 'novax-runner.ps1'), 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      });
      res.end(body);
    } catch (e) {
      sendJson(res, 500, { error: 'runner_missing', message: 'קובץ ההרצה לא נמצא.' });
    }
    return;
  }

  // A one-click repair for a machine whose novax.ps1 is out of date: it replaces
  // only that file and starts Vega, keeping the model and the runtime as they are.
  if (pathOnly === '/api/vega/repair' && req.method === 'GET') {
    const site = 'https://' + String(req.headers.host || 'novaxai-c7ak.onrender.com');
    const ps = [
      "$dest = Join-Path $env:LOCALAPPDATA 'NovaxAI\\novax.ps1';",
      "if (-not (Test-Path (Split-Path $dest))) { Write-Host '  Vega is not set up on this machine yet. Run the setup file first.' -ForegroundColor Yellow; exit 1 };",
      "$text = (Invoke-WebRequest -Uri '" + site + "/api/vega/runner' -UseBasicParsing).Content;",
      "[IO.File]::WriteAllText($dest, $text, (New-Object Text.UTF8Encoding($true)));",
      "Write-Host '  Vega updated.' -ForegroundColor Green"
    ].join(' ');
    const lines = [
      '@echo off',
      'setlocal',
      'echo Updating Vega. Nothing is downloaded again.',
      'powershell -NoProfile -ExecutionPolicy Bypass -Command "' + ps + '"',
      'if errorlevel 1 goto end',
      'powershell -NoProfile -ExecutionPolicy Bypass -File "%LOCALAPPDATA%\\NovaxAI\\novax.ps1" -Action restart',
      ':end',
      'pause'
    ];
    const body = lines.join('\r\n') + '\r\n';
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': 'attachment; filename="fix-vega.bat"',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    res.end(body);
    return;
  }

  if (pathOnly === '/api/vega/status') {
    const ve = ENGINES.find(function (e) { return e.id === 'vega'; });
    sendJson(res, 200, {
      configured: Boolean(ve && ve.base),
      online: Boolean(ve && engineReady(ve)),
      // why the home engine is or is not usable, without exposing its address
      probe: {
        ok: Boolean(LOCAL_PROBE.ok),
        code: LOCAL_PROBE.code,
        error: LOCAL_PROBE.error,
        ageSeconds: LOCAL_PROBE.at ? Math.round((Date.now() - LOCAL_PROBE.at) / 1000) : null
      },
      // how many answers this home engine has served since the server started,
      // so a chat can be confirmed to have come from it
      served: engineState('vega').count,
      lastChat: VEGA_LAST.at ? {
        ageSeconds: Math.round((Date.now() - VEGA_LAST.at) / 1000),
        firstMs: VEGA_LAST.firstMs, totalMs: VEGA_LAST.totalMs,
        ok: VEGA_LAST.ok, note: VEGA_LAST.note
      } : null
    });
    return;
  }

  if (pathOnly === '/api/gift/redeem' && req.method === 'POST') {
    const user = await currentUser(req);
    if (!user) {
      sendJson(res, 401, { error: 'auth_required', message: 'צריך להתחבר כדי לממש קוד מתנה.' });
      return;
    }
    const body = await readJson(req);
    const code = String((body && body.code) || '').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 40);
    if (code.length < 6) {
      sendJson(res, 400, { error: 'bad_code', message: 'הקוד קצר מדי. בדקו שהעתקתם אותו במלואו.' });
      return;
    }
    // A code is short, so guessing is cheap. Eight tries in ten minutes is
    // plenty for a person who mistyped and useless for anyone fishing.
    const gate = redeemGate(user.id);
    if (gate.blocked) {
      sendJson(res, 429, { error: 'too_many', message: 'יותר מדי ניסיונות. נסו שוב בעוד כמה דקות.' });
      return;
    }
    let out;
    try {
      out = await db.redeemGift(code, user.id);
    } catch (e) {
      console.error('[gift] redeem failed: ' + (e && e.message));
      sendJson(res, 500, { error: 'gift_failed', message: 'לא הצלחנו לממש את הקוד כרגע. נסו שוב.' });
      return;
    }
    if (!out.ok) {
      gate.hit();
      const msg = out.reason === 'already'
        ? 'הקוד הזה כבר מומש בחשבון שלכם.'
        : out.reason === 'used'
          ? 'הקוד הזה כבר נוצל במלואו.'
          : out.reason === 'inactive'
            ? 'הקוד הזה אינו פעיל.'
            : 'הקוד לא נמצא. בדקו שהעתקתם אותו נכון.';
      sendJson(res, 400, { error: out.reason, message: msg });
      return;
    }
    const planName = planFor(out.plan).name;
    console.log('[gift] ' + user.email + ' redeemed ' + out.plan + ' for ' + out.days + ' days');
    sendJson(res, 200, {
      ok: true,
      plan: out.plan,
      planName: planName,
      days: out.days,
      until: out.until,
      message: 'החשבון שודרג ל' + planName + ' ל-' + out.days + ' יום.'
    });
    return;
  }

  if (pathOnly === '/api/engines') {
    const engineUser = await currentUser(req);
    sendJson(res, 200, {
      engines: publicEngines(engineUser),
      plan: (engineUser && engineUser.plan) || 'free'
    });
    return;
  }

  if (pathOnly === '/api/status') {
    const user = await currentUser(req);
    const state = await limitState(req, user);
    sendJson(res, 200, {
      remaining: state.remaining,
      used: state.used,
      limit: state.limit,
      unlimited: Boolean(state.unlimited),
      mode: state.mode || 'messages',
      percent: state.percent,
      site: SITE_NAME,
      authed: state.authed,
      user: state.user
    });
    return;
  }

  // Chats are stored per account so a conversation made on the PC shows up on
  // the phone. Every read and write is scoped to the signed-in user; a chat id
  // that belongs to someone else simply does not exist here.
  if (pathOnly === '/api/chats/sync' && req.method === 'POST') {
    const user = await currentUser(req);
    if (!user) {
      sendJson(res, 401, { error: 'signin_required', message: 'צריך להתחבר כדי לשמור שיחות בחשבון.' });
      return;
    }
    let body = null;
    try { body = await readJson(req); } catch (e) { body = null; }
    const clean = [];
    const incoming = body && Array.isArray(body.chats) ? body.chats.slice(0, 100) : [];
    for (const c of incoming) {
      if (!c || typeof c.id !== 'string' || !c.id) continue;
      const msgs = Array.isArray(c.messages) ? c.messages.slice(-400).map(function (m) {
        const out = {
          id: String((m && m.id) || ''),
          role: m && m.role === 'user' ? 'user' : 'assistant',
          content: String((m && m.content) || '').slice(0, 20000)
        };
        if (m && m.at) out.at = Number(m.at) || 0;
        if (m && m.attachment) out.attachment = String(m.attachment).slice(0, 200);
        if (m && m.prompt) out.prompt = String(m.prompt).slice(0, 2000);
        return out;
      }) : [];
      clean.push({
        id: c.id.slice(0, 80),
        title: String(c.title || '').slice(0, 200),
        messages: msgs,
        deleted: Boolean(c.deleted),
        updatedAt: c.updatedAt || new Date().toISOString()
      });
    }
    try {
      const chats = await db.syncChats(user.id, clean, body && body.since);
      sendJson(res, 200, { now: new Date().toISOString(), chats: chats });
    } catch (e) {
      console.error('[chats] sync failed: ' + (e && e.message));
      sendJson(res, 500, { error: 'sync_failed', message: 'שמירת השיחות נכשלה כרגע.' });
    }
    return;
  }

  if (pathOnly === '/api/me') {
    const user = await currentUser(req);
    const state = await limitState(req, user);
    sendJson(res, 200, {
      user: user ? { name: user.name, email: user.email, plan: user.plan, planName: planFor(user.plan).name, planUntil: user.plan_until || null, created_at: user.created_at } : null,
      usage: { used: state.used, limit: state.limit, remaining: state.remaining, unlimited: Boolean(state.unlimited), mode: state.mode || 'messages', percent: state.percent },
      plan: planFor(user ? user.plan : 'free'),
      plans: publicPlans(),
      storage: db.mode
    });
    return;
  }

  if (pathOnly === '/api/plans') {
    sendJson(res, 200, { plans: publicPlans(), currency: CURRENCY, checkout: 'pending_processor' });
    return;
  }

  if (pathOnly === '/api/transcribe' && req.method === 'POST') {
    const tUser = await currentUser(req);
    if (!tUser) { sendJson(res, 401, { error: 'unauthorized', message: 'צריך להתחבר.' }); return; }
    const tKey = process.env.GROQ_API_KEY || '';
    if (!tKey) {
      sendJson(res, 503, {
        error: 'not_configured',
        message: 'תמלול הקלטות עוד לא הופעל בשרת. אפשר לכתוב את השאלה בטקסט.'
      });
      return;
    }
    let tBody;
    try { tBody = await readJson(req); } catch (e) { tBody = null; }
    const audio = tBody && typeof tBody.audio === 'string' ? tBody.audio : '';
    const m = audio.match(/^data:(audio\/[a-z0-9.+-]+);base64,(.+)$/i);
    if (!m) { sendJson(res, 400, { error: 'bad_audio', message: 'לא התקבלה הקלטה תקינה.' }); return; }
    if (audio.length > 12000000) { sendJson(res, 413, { error: 'too_large', message: 'ההקלטה ארוכה מדי. עד 8 מגה־בייט.' }); return; }
    try {
      const buf = Buffer.from(m[2], 'base64');
      const form = new FormData();
      form.append('file', new Blob([buf], { type: m[1] }), 'recording');
      form.append('model', process.env.GROQ_STT_MODEL || 'whisper-large-v3');
      form.append('language', 'he');
      form.append('response_format', 'json');
      const r = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST', headers: { Authorization: 'Bearer ' + tKey }, body: form
      });
      const out = await r.json().catch(() => null);
      if (!r.ok) {
        sendJson(res, 502, { error: 'stt_failed', message: 'התמלול נכשל כרגע. אפשר לכתוב את השאלה בטקסט.' });
        return;
      }
      sendJson(res, 200, { text: String((out && out.text) || '').trim() });
    } catch (e) {
      sendJson(res, 502, { error: 'stt_failed', message: 'התמלול נכשל כרגע. אפשר לכתוב את השאלה בטקסט.' });
    }
    return;
  }

  if (pathOnly === '/api/chat' && req.method === 'POST') {
    await handleChat(req, res);
    return;
  }

  if ((pathOnly === '/api/auth/signup' || pathOnly === '/api/auth/login') && req.method === 'POST' && process.env.ALLOW_PASSWORD !== '1') {
    sendJson(res, 403, {
      error: 'google_only',
      message: 'הכניסה לאתר עכשיו עם חשבון Google בלבד.'
    });
    return;
  }
  if (pathOnly === '/api/auth/signup' && req.method === 'POST') {
    await handleSignup(req, res);
    return;
  }

  if (pathOnly === '/api/auth/login' && req.method === 'POST') {
    await handleLogin(req, res);
    return;
  }

  if (pathOnly === '/api/auth/google' && req.method === 'GET') {
    sendJson(res, 200, { clientId: GOOGLE_CLIENT_ID });
    return;
  }
  if (pathOnly === '/api/auth/google' && req.method === 'POST') {
    await handleGoogleAuth(req, res);
    return;
  }
  if (pathOnly === '/api/auth/logout' && req.method === 'POST') {
    await handleLogout(req, res);
    return;
  }

  if (pathOnly === '/api/checkout' && req.method === 'POST') {
    await handleCheckout(req, res);
    return;
  }

  if (pathOnly.indexOf('/api/admin/') === 0) {
    await handleAdmin(req, res, pathOnly);
    return;
  }

  if (pathOnly === '/healthz') {
    sendJson(res, 200, {
      ok: true,
      storage: db.mode,
      engines: ENGINES.filter(engineReady).map((e) => e.id)
    });
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { error: 'method_not_allowed' });
    return;
  }

  if (pathOnly === '/admin') {
    const adminUser = await currentUser(req);
    if (!isAdmin(adminUser)) {
      serveFile(res, 'admin-denied.html', 403);
      return;
    }
    serveFile(res, ADMIN_PAGE);
    return;
  }

  if (pathOnly === '/' || pathOnly === '/index.html') {
    serveFile(res, LANDING_PAGE);
    return;
  }

  if (PAGES[pathOnly]) {
    serveFile(res, PAGES[pathOnly]);
    return;
  }

  serveStatic(req, res, url);
}

// ---- Server ---------------------------------------------------------------
const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    console.error('request failed: ' + (err && err.stack ? err.stack : err));
    if (!res.headersSent) {
      sendJson(res, 500, { error: 'server_error', message: 'משהו נשבר אצלנו. נסו שוב.' });
    } else {
      try { res.end(); } catch (_) {}
    }
  });
});

db.init().then(async () => {
  await loadVegaUrl();
  // Keep the local engine's availability fresh without waiting on it per request.
  const localEngine = ENGINES.find((e) => e.probe);
  if (localEngine && localEngine.key && endpoint(localEngine.base) && localEngine.model) {
    probeLocal(localEngine);
    setInterval(() => probeLocal(localEngine), 60000).unref();
  }
  server.listen(PORT, () => {
    console.log(SITE_NAME + ' listening on port ' + PORT + '; storage: ' + db.mode + '; ready engines: ' +
      (ENGINES.filter(engineReady).map((e) => e.id).join(', ') || 'none'));
    // Measure the home engine straight away, so the first visitor after a
    // deploy does not land in a window where nothing is known about it.
    const ve = vegaEngine();
    if (ve && ve.base) {
      setTimeout(function () { probeLocal(ve); }, 500);
      setInterval(function () { probeLocal(ve); }, 20000);
    }
  });
});
