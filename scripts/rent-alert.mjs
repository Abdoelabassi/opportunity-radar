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

const enc = encodeURI;
const SOURCES = [
  // Avito: newest first by default
  ...[['rabat', 'Rabat'], ['salé', 'Salé'], ['temara', 'Temara']].flatMap(([slug, city]) => [
    { site: 'avito', city, url: enc(`https://www.avito.ma/fr/${slug}/appartements-à_louer`) },
    { site: 'avito', city, url: enc(`https://www.avito.ma/fr/${slug}/appartements-à_louer?o=2`) },
    { site: 'avito', city, url: enc(`https://www.avito.ma/fr/${slug}/colocations`) },
  ]),
  ...[['rabat', 'Rabat'], ['sal%C3%A9', 'Salé'], ['sale-', 'Salé'], ['temara', 'Temara']].flatMap(([slug, city]) => [
    { site: 'mubawab', city, url: `https://www.mubawab.ma/fr/ct/${slug}/immobilier-a-louer` },
  ]),
  { site: 'mubawab', city: 'Salé', url: 'https://www.mubawab.ma/fr/st/sale/immobilier-a-louer' },
  ...[['rabat-t590', 'Rabat'], ['sale-t592', 'Salé'], ['temara-t605', 'Temara']].flatMap(([slug, city]) => [
    { site: 'marocannonces', city, url: `https://www.marocannonces.com/maroc/location-immobilier-b305-${slug.split('-')[1]}.html` },
    { site: 'marocannonces', city, url: `https://www.marocannonces.com/maroc/${slug}.html` },
  ]),
  { site: 'marocannonces', city: 'Rabat', url: 'https://www.marocannonces.com/categorie/305/Location-immobilier.html' },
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

function parse(html, src) {
  const out = new Map();
  const re = src.site === 'marocannonces'
    ? /(?:https?:\/\/www\.marocannonces\.com)?\/categorie\/3\d\d\/Location-immobilier\/[^"'\s<>]*?annonce\/(\d{5,})\/[^"'\s<>]+?\.html/g
    : src.site === 'avito'
    ? /(?:https?:\/\/www\.avito\.ma)?\/fr\/[^"'\s<>]+?_(\d{6,})\.htm/g
    : /(?:https?:\/\/www\.mubawab\.ma)?\/fr\/a\/(\d{5,})\/[^"'\s<>]*/g;
  const host = { avito: 'https://www.avito.ma', mubawab: 'https://www.mubawab.ma', marocannonces: 'https://www.marocannonces.com' }[src.site];
  let m;
  while ((m = re.exec(html))) {
    const id = `${src.site}:${m[1]}`;
    if (out.has(id)) continue;
    const url = decode(m[0].startsWith('http') ? m[0] : host + m[0]);
    // the listing card is the HTML right after the link
    const after = html.slice(m.index, m.index + 2500);
    const text = strip(after.replace(/^[^>]*>/, ''));
    const price = priceOf(text);
    let title = (after.match(/title="([^"]{8,200})"/) || [])[1];
    title = title ? decode(title) : slugTitle(url);
    let area = '';
    if (src.site === 'avito') area = (url.match(/avito\.ma\/fr\/([^/]+)\//) || [])[1] || '';
    out.set(id, { id, site: src.site, city: src.city, url, title, price, area: decodeURIComponent(area).replace(/_/g, ' '), snippet: text.slice(0, 300) });
  }
  return [...out.values()];
}

const BAD = /\b(villa|bureau|plateau|magasin|local commercial|terrain|entrep[oô]t|par nuit|la nuit|\/ ?nuit|par jour|\/ ?jour|vacances|courte dur[ée]e|journ[ée]e|achat|à vendre|a vendre)\b/i;
function kindOf(t) {
  if (/\b(chambre|coloc|colocation|room|lit)\b/i.test(t) && !/\b\d\s*chambres\b/i.test(t)) return 'Room';
  if (/\bstudio\b/i.test(t)) return 'Studio';
  return 'Apartment';
}
function tooBig(t) {
  const m = t.match(/\b(\d)\s*(chambres|pi[eè]ces)\b/i);
  return m && Number(m[1]) > (/pi[eè]ces/i.test(m[2]) ? 3 : 2);
}

function keep(l) {
  if (l.price == null || l.price < MIN || l.price > MAX) return false;
  const t = `${l.title} ${l.url}`;
  if (BAD.test(t) || tooBig(t)) return false;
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

function card(l) {
  const msg = `Salam, je suis intéressé par votre annonce "${l.title.slice(0, 70)}" à ${l.price} DH. Est-elle toujours disponible ? Je peux visiter rapidement. Merci.`;
  return [
    `🏠 ${l.price} DH · ${kindOf(l.title)} · ${l.city}${l.area && l.area.toLowerCase() !== l.city.toLowerCase() ? ' (' + l.area + ')' : ''}`,
    l.title.slice(0, 90),
    l.url,
    `✉️ ${msg}`,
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
  report.sources.push({ url: src.url, status: r.status, bytes: r.html.length, parsed: items.length, withPrice: items.filter((i) => i.price).length, kept: kept.length, error: r.error, sample: items[0] || (r.html ? strip(r.html).slice(0, 400) : '') });
  for (const l of kept) all.set(l.id, l);
  if (process.env.RENT_DEBUG && r.html) {
    fs.mkdirSync(path.join(OUT_DIR, 'debug'), { recursive: true });
    fs.writeFileSync(path.join(OUT_DIR, 'debug', `${report.sources.length}-${src.site}.html`), `<!-- ${src.url} -->\n` + r.html.slice(0, 400000));
  }
  await new Promise((s) => setTimeout(s, 1500));
}

const listings = [...all.values()].sort((a, b) => a.price - b.price);
const fresh = listings.filter((l) => !state.seen[l.id]);
const now = Date.now();
for (const l of listings) state.seen[l.id] ||= now;
// forget listings not seen for 45 days
for (const [id, t] of Object.entries(state.seen)) if (now - t > 45 * 864e5) delete state.seen[id];

const sendLog = [];
const hasKey = !!(PHONE && APIKEY);
if (hasKey && (!state.welcomed || TEST)) {
  const top = listings.slice(0, 5);
  const head = `✅ Rent alert is on: Rabat, Salé, Temara · ${MIN}–${MAX} DH.\nI check Avito and Mubawab every ~10 min and send only NEW listings.\n${listings.length} matching listings right now. Cheapest:`;
  sendLog.push(await whatsapp(head));
  for (const l of top) sendLog.push(await whatsapp(card(l)));
  state.welcomed = true;
} else if (hasKey && !firstRun) {
  for (const l of fresh.slice(0, 8)) {
    sendLog.push(await whatsapp(`🆕 NEW\n${card(l)}`));
    await new Promise((s) => setTimeout(s, 4000));
  }
  if (fresh.length > 8) sendLog.push(await whatsapp(`…and ${fresh.length - 8} more new listings. Lowest prices were sent first.`));
}

report.total = listings.length; report.fresh = firstRun ? 0 : fresh.length; report.firstRun = firstRun; report.hasKey = hasKey; report.send = sendLog;
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, 'seen.json'), JSON.stringify(state));
fs.writeFileSync(path.join(OUT_DIR, 'last-run.json'), JSON.stringify(report, null, 1));
fs.writeFileSync(path.join(OUT_DIR, 'listings.json'), JSON.stringify(listings, null, 1));
console.log(JSON.stringify({ total: listings.length, fresh: report.fresh, firstRun, hasKey, send: sendLog }, null, 1));
for (const s of report.sources) console.log(s.status, s.bytes, s.parsed, s.withPrice, s.kept, s.url);
