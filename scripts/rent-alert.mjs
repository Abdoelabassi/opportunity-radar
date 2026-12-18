// Rent alert: watches Avito and Mubawab for cheap rentals in Rabat, Salé and Temara
// and sends new ones to your own WhatsApp through CallMeBot.
// State (listings already seen) lives in the `rent-state` branch, written by the workflow.
import fs from 'node:fs';
import path from 'node:path';

const MIN = Number(process.env.RENT_MIN || 700);
const MAX = Number(process.env.RENT_MAX || 3000);
const STATE_IN = process.env.STATE_IN || 'seen.json';
const OUT_DIR = process.env.OUT_DIR || 'rent-out';
const PHONE = (process.env.CALLMEBOT_PHONE || '').trim();
const APIKEY = (process.env.CALLMEBOT_APIKEY || '').trim();
const TEST = !!process.env.RENT_TEST;
const TG_TOKEN = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
let tgChat = (process.env.TELEGRAM_CHAT_ID || '').trim();

const enc = encodeURI;
const DEEP = new Date().getUTCMinutes() < 10 || !!process.env.RENT_DEBUG || !!process.env.RENT_TEST;
const MUB = [`immobilier-a-louer:prmn:${MIN}:prmx:${MAX}`];
const SOURCES = [
  // Avito blocks GitHub's servers (Cloudflare challenge); kept so it starts working if that changes
  ...[['rabat', 'Rabat'], ['salé', 'Salé'], ['temara', 'Temara']].map(([slug, city]) =>
    ({ site: 'avito', city, url: enc(`https://www.avito.ma/fr/${slug}/appartements-à_louer`) })),
  ...[['rabat', 'Rabat'], ['sal%C3%A9', 'Salé'], ['temara', 'Temara']].flatMap(([slug, city]) =>
    MUB.map((q) => ({ site: 'mubawab', city, url: `https://www.mubawab.ma/fr/ct/${slug}/${q}` }))),
  // MarocAnnonces: page 1 every run, deeper pages once an hour (the site blocks if hit too often)
  ...[['t590', 'Rabat'], ['t592', 'Salé'], ['t605', 'Temara']].flatMap(([t, city]) => (DEEP ? [1, 2, 3, 4, 5, 6] : [1]).map((p) =>
    ({ site: 'marocannonces', city, url: `https://www.marocannonces.com/maroc/location-immobilier-b305-${t}.html?pge=${p}` }))),
  ...[['rabat', 'Rabat'], ['sale', 'Salé'], ['temara', 'Temara']].map(([slug, city]) =>
    ({ site: 'sarouty', city, url: `https://www.sarouty.ma/louer/${slug}/appartements-a-louer/` })),
];

const HEADERS = {
  'user-agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36',
  'accept': 'text/html,application/xhtml+xml',
  'accept-language': 'fr-MA,fr;q=0.9,ar;q=0.8,en;q=0.6',
};

const decode = (s) => s
  .replace(/&nbsp;|&#160;|\u202f|\u00a0/g, ' ').replace(/&amp;/g, '&').replace(/&#x27;|&#39;|&apos;/g, "'")
  .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n));
const strip = (h) => decode(h.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

function priceOf(text) {
  // "1 500 DH", "1.500 DH", "1500 MAD", "1 500 DH / mois"
  const m = text.match(/(\d{1,3}(?:[ .,]\d{3})+|\d{3,6})\s*(?:DH|MAD|Dhs?)\b/i);
  return m ? Number(m[1].replace(/[ .,]/g, '')) : null;
}

function slugTitle(url) {
  const last = decodeURIComponent(url.split('/').pop() || '').replace(/\.htm.*$/, '').replace(/_\d+$/, '');
  return last.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

const num = (x) => { const n = Number(String(x).replace(/[^\d]/g, '')); return n || null; };
const grab = (re, t) => (t.match(re) || [])[1];

function parse(html, src) {
  const out = [];
  if (src.site === 'mubawab') {
    for (const c of html.split(/class="row adBoxListing/).slice(1)) {
      const url = grab(/linkRef="([^"]+)"/, c); if (!url) continue;
      const id = grab(/\/fr\/a\/(\d+)/, url);
      const priceTxt = grab(/<bdi[^>]*>([^<]+)<\/bdi>\s*<span class="priceCurrency">/, c);
      const where = strip(grab(/<span class="adCity[^"]*">([\s\S]*?)<\/span>/, c) || '');
      const beds = num(grab(/(\d+)\s*Ch\./, c) || '');
      const m2 = num(grab(/([\d ]+)\s*m²/, strip(c)) || '');
      const title = decode(grab(/alt="([^"]+)"/, c) || slugTitle(url));
      out.push({ id: `mubawab:${id}`, site: 'mubawab', city: src.city, url: decode(url), title, price: priceTxt ? num(priceTxt) : null, area: where, beds, m2, kindHint: where });
    }
  } else if (src.site === 'marocannonces') {
    for (const c of html.split(/<article class="listing/).slice(1)) {
      const href = grab(/href="(categorie\/(\d+)\/[^"]*annonce\/\d+\/[^"]+)"/, c); if (!href) continue;
      const cat = Number(grab(/categorie\/(\d+)\//, href));
      if (![321, 323, 324].includes(cat)) continue; // apartments, studios, colocation only
      const id = grab(/annonce\/(\d+)\//, href);
      out.push({ id: `marocannonces:${id}`, site: 'marocannonces', city: src.city, url: 'https://www.marocannonces.com/' + encodeURI(decodeURI(decode(href))),
        title: strip(grab(/<h3>([\s\S]*?)<\/h3>/, c) || slugTitle(href)), price: num(grab(/<strong class="price">([^<]*)</, c) || ''),
        area: strip(grab(/<span class="location">([\s\S]*?)<\/span>/, c) || ''), kindHint: { 321: 'Appartement', 323: 'Studio', 324: 'Colocation' }[cat] });
    }
  } else if (src.site === 'sarouty') {
    const nd = (html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/) || [])[1];
    const found = [];
    const walk = (o, d = 0) => {
      if (!o || typeof o !== 'object' || d > 14) return;
      if (Array.isArray(o)) return o.forEach((x) => walk(x, d + 1));
      const url = o.share_url || o.shareUrl || o.details_path || o.detailsPath || o.url;
      const price = o.price && (o.price.value ?? o.price.amount ?? (typeof o.price === 'number' ? o.price : null));
      if (o.id && url && price != null && /louer|propri|plp|\/fr\//i.test(String(url))) found.push(o);
      for (const k in o) walk(o[k], d + 1);
    };
    try { walk(JSON.parse(nd)); } catch {}
    for (const o of found) {
      const url = String(o.share_url || o.shareUrl || o.details_path || o.detailsPath || o.url);
      const period = String((o.price && (o.price.period || o.price.frequency)) || '');
      out.push({ id: `sarouty:${o.id}`, site: 'sarouty', city: src.city, url: url.startsWith('http') ? url : 'https://www.sarouty.ma' + url,
        title: String(o.title || o.name || slugTitle(url)), price: Number(o.price.value ?? o.price.amount ?? o.price) || null,
        area: String((o.location && (o.location.full_name || o.location.name)) || ''), beds: Number(o.bedrooms || o.bedrooms_value) || null,
        m2: Number((o.size && (o.size.value || o.size)) || 0) || null, kindHint: `${(o.property_type || o.propertyType || '')} ${/daily|nuit|jour/i.test(period) ? 'par nuit' : ''}`.trim() });
    }
  } else {
    const re = /(?:https?:\/\/www\.avito\.ma)?\/fr\/[^"'\s<>]+?_(\d{6,})\.htm/g;
    const seen = new Set(); let m;
    while ((m = re.exec(html))) {
      if (seen.has(m[1])) continue; seen.add(m[1]);
      const url = decode(m[0].startsWith('http') ? m[0] : 'https://www.avito.ma' + m[0]);
      const after = html.slice(m.index, m.index + 2500);
      out.push({ id: `avito:${m[1]}`, site: 'avito', city: src.city, url, title: slugTitle(url), price: priceOf(strip(after.replace(/^[^>]*>/, ''))),
        area: decodeURIComponent((url.match(/avito\.ma\/fr\/([^/]+)\//) || [])[1] || '').replace(/_/g, ' ') });
    }
  }
  return out;
}

const BAD = /\b(villa|bureau|plateau|magasin|local commercial|terrain|entrep[oô]t|par nuit|la nuit|\/ ?nuit|par jour|\/ ?jour|vacances|courte dur[ée]e|journ[ée]e|achat|à vendre|a vendre)\b/i;
function kindOf(l) {
  const t = `${l.kindHint || ''} ${l.title}`;
  if (/\b(coloc|colocation|room)\b/i.test(t) || (/^\s*chambre\b/i.test(t) && !/\b\d\s*chambres\b/i.test(t))) return 'Room';
  if (/\bstudio\b/i.test(t)) return 'Studio';
  return 'Apartment';
}
function tooBig(t) {
  const m = t.match(/\b(\d)\s*(chambres|pi[eè]ces)\b/i);
  return m && Number(m[1]) > (/pi[eè]ces/i.test(m[2]) ? 3 : 2);
}

function keep(l) {
  if (l.price == null || l.price < MIN || l.price > MAX) return false;
  const t = `${l.kindHint || ''} ${l.title} ${l.url}`;
  if (BAD.test(t) || tooBig(t) || (l.beds && l.beds > 2)) return false;
  const norm = (x) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  if (l.site === 'marocannonces' && !norm(l.area).includes(norm(l.city))) return false;
  return true;
}

async function get(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 25000);
  try {
    const r = await fetch(url, { headers: HEADERS, signal: ctl.signal, redirect: 'follow' });
    return { status: r.status, html: await r.text() };
  } catch (e) {
    return { status: 0, html: '', error: String(e) };
  } finally { clearTimeout(timer); }
}

async function whatsapp(text) {
  if (!PHONE || !APIKEY) return 'no-key';
  const u = `https://api.callmebot.com/whatsapp.php?phone=${encodeURIComponent(PHONE)}&apikey=${encodeURIComponent(APIKEY)}&text=${encodeURIComponent(text)}`;
  for (let i = 0; i < 3; i++) {
    const r = await get(u);
    if (r.status === 200 && !/error|invalid/i.test(r.html.slice(0, 500))) return 'sent';
    await new Promise((s) => setTimeout(s, 8000));
    if (i === 2) return `failed ${r.status}: ${strip(r.html).slice(0, 160)}`;
  }
}

async function telegram(text) {
  if (!TG_TOKEN || !tgChat) return 'no-telegram';
  try {
    const r = await fetch(`https://api.telegram.org/bot${TG_TOKEN}/sendMessage`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: tgChat, text, disable_web_page_preview: false }),
    });
    return r.ok ? 'tg-sent' : `tg-failed ${r.status}`;
  } catch (e) { return 'tg-failed ' + e; }
}

// sends to every channel that is set up (WhatsApp via CallMeBot, Telegram)
async function notify(text) {
  const out = [await whatsapp(text), await telegram(text)].filter((x) => !/^no-/.test(x));
  return out.join(',') || 'no-channel';
}

function card(l) {
  const msg = `Salam, je suis intéressé par votre annonce "${l.title.slice(0, 70)}" à ${l.price} DH. Est-elle toujours disponible ? Je peux visiter rapidement. Merci.`;
  return [
    `🏠 ${l.price} DH · ${kindOf(l)}${l.beds ? ' · ' + l.beds + ' ch.' : ''}${l.m2 ? ' · ' + l.m2 + ' m²' : ''} · ${l.area || l.city} · ${l.site}`,
    l.title.slice(0, 90).replace(/\s+/g, ' '),
    ...(l.note ? [l.note] : []),
    l.url,
    `👉 Open the link and tap WhatsApp / Appeler. Message to paste:`,
    msg,
  ].join('\n');
}

const state = (() => { try { return JSON.parse(fs.readFileSync(STATE_IN, 'utf8')); } catch { return {}; } })();
state.seen ||= {};
const firstRun = Object.keys(state.seen).length === 0;

const report = { at: new Date().toISOString(), min: MIN, max: MAX, sources: [] };
const all = new Map();
for (const src of SOURCES) {
  const r = await get(src.url);
  const items = r.html ? parse(r.html, src) : [];
  const kept = items.filter(keep);
  report.sources.push({ url: src.url, status: r.status, bytes: r.html.length, count: grab(/id="spanNumItems">(\d+)/, r.html), parsed: items.length, withPrice: items.filter((i) => i.price).length, kept: kept.length, error: r.error, sample: items[0] || (r.html ? strip(r.html).slice(0, 400) : '') });
  for (const l of kept) all.set(l.id, l);
  if (process.env.RENT_DEBUG && r.html) {
    fs.mkdirSync(path.join(OUT_DIR, 'debug'), { recursive: true });
    fs.writeFileSync(path.join(OUT_DIR, 'debug', `${report.sources.length}-${src.site}.html`), `<!-- ${src.url} -->\n` + r.html.slice(0, 400000));
  }
  await new Promise((s) => setTimeout(s, 1500));
}

// Monthly rent only: open each new listing once and read its description.
// Short stays (per night / per day / holiday) are dropped. A whole flat that is very cheap
// is kept only if the ad itself says the rent is monthly or long-term.
const SHORT = /(par|\/|à la)\s*(nuit|nuitée|journée|jour|semaine)\b|\bnuit[ée]es?\b|courte?s?\s+dur[ée]e|court\s+s[ée]jour|s[ée]jours?\s+(de\s+)?court|location\s+(de\s+)?vacances|pour\s+(les\s+|vos\s+)?vacances|saisonni[eè]re?|week-?end|airbnb|journalier|booking|\brahn\b|الرهن|للكراء اليومي|يوميا|لليلة|الليلة|بالليلة/i;
const MONTHLY = /par\s+mois|\/\s*mois|mensuel|longue\s+dur[ée]e|long\s+terme|à l'ann[ée]e|annuel|شهري|في الشهر|للشهر|سنوي/i;
state.checked4 ||= {};
report.checks = [];
for (const l of all.values()) {
  if (state.checked4[l.id]) continue;
  const r = await get(l.url);
  const h1 = r.html.search(/<h1[\s>]/i);
  let desc = '';
  const ld = r.html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  const ldDesc = ld && (ld[1].match(/"description"\s*:\s*"((?:[^"\\]|\\.)*)"/) || [])[1];
  if (r.status === 200 && ldDesc) { try { desc = JSON.parse(`"${ldDesc}"`); } catch { desc = ldDesc; } }
  else if (r.status === 200 && h1 >= 0) desc = strip(r.html.slice(h1, h1 + 9000));
  const t = `${l.title} ${desc}`;
  const verdict = !desc ? 'unread' : SHORT.test(t) ? 'short' : MONTHLY.test(t) ? 'monthly' : 'unknown';
  if (verdict !== 'unread') state.checked4[l.id] = verdict;
  const hit = t.match(SHORT) || t.match(MONTHLY);
  if (hit) state.hits = { ...(state.hits || {}), [l.id]: hit[0] };
  report.checks.push({ id: l.id, price: l.price, status: r.status, bytes: r.html.length, h1, verdict, hit: hit ? t.slice(Math.max(0, hit.index - 60), hit.index + 40) : '' });
  if (process.env.RENT_DEBUG && report.checks.length <= 2) fs.mkdirSync(path.join(OUT_DIR, 'debug'), { recursive: true }), fs.writeFileSync(path.join(OUT_DIR, 'debug', `detail-${l.id.replace(':', '-')}.html`), r.html.slice(0, 300000));
  await new Promise((s) => setTimeout(s, 1200));
}
// Keep everything, but label what looks like a short stay, a rahn deal or a nightly price
const noteOf = (l) => {
  const v = state.checked4[l.id] || 'unread';
  const hit = (state.hits || {})[l.id] || '';
  if (v === 'short' && /rahn|الرهن/i.test(hit)) return '⚠️ Rahn deal: needs a big deposit';
  if (v === 'short') return '⚠️ Ad mentions short stays / per night';
  if (kindOf(l) !== 'Room' && l.price < 1500 && v !== 'monthly') return '⚠️ Price may be per night: check the ad';
  return '';
};
for (const l of all.values()) l.note = noteOf(l);
const current = [...all.values()];
// archive: listings drop off page 1 quickly, so keep everything seen in the last 21 days
state.archive ||= {};
for (const l of current) state.archive[l.id] = { ...l, lastSeen: new Date().toISOString() };
for (const [id, l] of Object.entries(state.archive)) {
  if (Date.now() - new Date(l.lastSeen) > 21 * 864e5 || !keep(l)) delete state.archive[id];
  else l.note = noteOf(l);
}
const listings = current.sort((a, b) => a.price - b.price);
// a site seen for the first time (or back after being blocked) is recorded silently, so it can't flood you
state.sites ||= {};
const fresh = listings.filter((l) => !state.seen[l.id] && state.sites[l.site]);
for (const l of listings) state.sites[l.site] = true;
const now = Date.now();
for (const l of listings) state.seen[l.id] ||= now;
// forget listings not seen for 45 days
for (const [id, t] of Object.entries(state.seen)) if (now - t > 45 * 864e5) delete state.seen[id];
for (const id of Object.keys(state.checked4)) if (!state.seen[id] && !all.has(id)) delete state.checked4[id];

const sendLog = [];
// Telegram: if no chat id is set, take it from the last person who wrote /start to the bot
if (TG_TOKEN && !tgChat) {
  tgChat = state.tgChat || '';
  try {
    const u = await (await fetch(`https://api.telegram.org/bot${TG_TOKEN}/getUpdates`)).json();
    const msgs = (u.result || []).map((x) => x.message).filter(Boolean);
    if (msgs.length) tgChat = String(msgs[msgs.length - 1].chat.id);
  } catch {}
  if (tgChat && tgChat !== state.tgChat) { state.tgChat = tgChat; state.welcomed = false; }
}
const hasKey = !!((PHONE && APIKEY) || (TG_TOKEN && tgChat));
if (hasKey && (!state.welcomed || TEST)) {
  const top = listings.slice(0, 5);
  const head = `✅ Rent alert is on: Rabat, Salé, Temara · ${MIN}–${MAX} DH.\nI check Mubawab, MarocAnnonces and Sarouty every ~10 min and send only NEW listings.\n${listings.length} matching listings right now. Cheapest:`;
  sendLog.push(await notify(head));
  for (const l of top) { await new Promise((s) => setTimeout(s, 4000)); sendLog.push(await notify(card(l))); }
  state.welcomed = true;
} else if (hasKey && !firstRun) {
  for (const l of fresh.slice(0, 8)) {
    sendLog.push(await notify(`🆕 NEW\n${card(l)}`));
    await new Promise((s) => setTimeout(s, 4000));
  }
  if (fresh.length > 8) sendLog.push(await notify(`…and ${fresh.length - 8} more new listings. Lowest prices were sent first.`));
}

report.total = listings.length; report.fresh = firstRun ? 0 : fresh.length; report.firstRun = firstRun; report.hasKey = hasKey; report.send = sendLog;
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, 'seen.json'), JSON.stringify(state));
fs.writeFileSync(path.join(OUT_DIR, 'last-run.json'), JSON.stringify(report, null, 1));
fs.writeFileSync(path.join(OUT_DIR, 'listings.json'), JSON.stringify(Object.values(state.archive).sort((a, b) => a.price - b.price).map((l) => ({ ...l, kind: kindOf(l), firstSeen: new Date(state.seen[l.id] || Date.now()).toISOString() })), null, 1));
console.log(JSON.stringify({ total: listings.length, fresh: report.fresh, firstRun, hasKey, send: sendLog }, null, 1));
for (const s of report.sources) console.log(s.status, s.bytes, s.parsed, s.withPrice, s.kept, s.url);
