// Real places from OpenStreetMap through Nominatim: no key, no billing, and
// only entries that actually exist in OSM. Nothing is invented here.
const UA = 'NovaxAI/1.0 (place lookup)';
const KINDS = ['restaurant', 'fast_food', 'cafe', 'pub', 'bar', 'ice_cream', 'bakery', 'food_court'];

async function getJson(url, ms) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms || 9000);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': UA, 'Accept': 'application/json', 'Accept-Language': 'he' } });
    if (!r.ok) return null;
    return await r.json();
  } catch (e) {
    return null;
  } finally {
    clearTimeout(t);
  }
}

function cleanAddress(display, name) {
  let parts = String(display || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
  if (parts.length > 1 && name && parts[0] === name) parts = parts.slice(1);
  // "רחוב 5, שכונה, תל אביב-יפו, מחוז, ישראל" -> "רחוב 5, תל אביב-יפו"
  const keep = parts.slice(0, 1);
  const city = parts.find(function (p) { return /תל|ירושלים|חיפה|באר|רמת|פתח|אשדוד|נתניה|הרצליה|רעננה|כפר|ראשל|רחובות|מודיעין|אילת|טבריה|נצרת|בני|גבעתיים|חולון|בת ים/.test(p); });
  if (city && keep.indexOf(city) === -1) keep.push(city);
  return keep.join(', ');
}

const WHAT = [
  [/פיצה|pizza/i, 'פיצה'], [/סושי|sushi/i, 'סושי'], [/חומוס|hummus/i, 'חומוס'],
  [/שווארמה|shawarma/i, 'שווארמה'], [/בורגר|burger/i, 'בורגר'], [/פלאפל|falafel/i, 'פלאפל'],
  [/קפה|בית קפה|coffee|cafe/i, 'בית קפה'], [/בר|pub/i, 'בר'],
  [/גלידה|ice cream/i, 'גלידה'], [/מאפייה|bakery/i, 'מאפייה'], [/מסעד|restaurant|אוכל|food|eat/i, 'מסעדה']
];

// Turn "תמליץ לי על פיצה טובה בתל אביב" into "פיצה תל אביב": a place type and a
// city. Without a city we do not guess - a made-up location is worse than none.
function toSearch(text) {
  const t = String(text || '').replace(/[?.!,]/g, ' ').replace(/\s+/g, ' ').trim();
  let what = '';
  for (const [re, word] of WHAT) { if (re.test(t)) { what = word; break; } }
  const m = t.match(/(?:ב|באזור|באזור\s|near|in)\s*([\u0590-\u05FFa-zA-Z'\- ]{2,30})$/);
  let where = m ? m[1].trim() : '';
  where = where.replace(/^(אזור|the)\s+/i, '').replace(/\s+(של|ב)$/, '').trim();
  if (!where) {
    const known = ['תל אביב', 'ירושלים', 'חיפה', 'באר שבע', 'אילת', 'נתניה', 'הרצליה', 'רמת גן', 'פתח תקווה', 'ראשון לציון', 'חולון', 'בת ים', 'רעננה', 'כפר סבא', 'מודיעין', 'אשדוד', 'טבריה', 'צפת', 'נצרת'];
    const hit = known.find(function (c) { return t.indexOf(c) !== -1; });
    where = hit || '';
  }
  if (!where || !what) return '';
  return (what + ' ' + where).slice(0, 80);
}

async function findPlaces(text, limit) {
  const want = Math.min(Number(limit) || 5, 5);
  const q = toSearch(text);
  if (!q) return { area: '', items: [] };
  const url = 'https://nominatim.openstreetmap.org/search?format=json&limit=20&extratags=1&accept-language=he&q=' + encodeURIComponent(q);
  const raw = await getJson(url);
  const list = Array.isArray(raw) ? raw : [];
  const items = [];
  const seen = new Set();
  for (const x of list) {
    if (KINDS.indexOf(x.type) === -1 && KINDS.indexOf(x.class) === -1) continue;
    const name = String(x.name || (x.display_name || '').split(',')[0] || '').trim();
    const lat = Number(x.lat), lon = Number(x.lon);
    if (!name || !isFinite(lat) || !isFinite(lon)) continue;
    const key = name + '|' + lat.toFixed(3) + ',' + lon.toFixed(3);
    if (seen.has(key)) continue;
    seen.add(key);
    const address = cleanAddress(x.display_name, name);
    items.push({
      name: name,
      kind: x.type === 'fast_food' ? 'מזון מהיר' : (x.type === 'cafe' ? 'בית קפה' : (x.type === 'restaurant' ? 'מסעדה' : x.type)),
      address: address,
      lat: lat, lon: lon,
      link: 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(name + ' ' + address),
      osm: 'https://www.openstreetmap.org/' + (x.osm_type || 'node') + '/' + (x.osm_id || ''),
      source: 'OpenStreetMap'
    });
    if (items.length >= want) break;
  }
  return { area: (list[0] && list[0].display_name) || '', items: items };
}

module.exports = { findPlaces: findPlaces };
