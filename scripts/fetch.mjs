// Pulls every source in sources.json, normalises the records and writes
// public/data/opportunities.json + public/data/status.json.
// Usage: node scripts/fetch.mjs            (live, used by GitHub Actions)
//        node scripts/fetch.mjs --fixtures (offline test with scripts/fixtures/*)

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { XMLParser } from 'fast-xml-parser';
import {
  fromInspire, typeFromTitle, isTeaching, isRelevant, snippet, stripHtml, deadlineFromText, cityOf,
} from '../src/lib/classify.mjs';

const FIXTURES = process.argv.includes('--fixtures');
const OUT_DIR = new URL('../public/data/', import.meta.url);
const UA = 'opportunity-radar/1.0 (personal job tracker; GitHub Pages)';
const xml = new XMLParser({ ignoreAttributes: false, cdataPropName: false, trimValues: true });

async function getText(src) {
  if (src.kind === 'jooble') return getJooble(src);
  if (FIXTURES) {
    return readFile(new URL(`./fixtures/${src.id}.txt`, import.meta.url), 'utf8');
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);
  try {
    const res = await fetch(src.url, { headers: { 'User-Agent': UA, Accept: '*/*' }, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

// Jooble (covers Morocco) needs a free API key, stored as the JOOBLE_API_KEY
// repository secret. Without it the source is skipped, not marked as failed.
async function getJooble(src) {
  const key = process.env.JOOBLE_API_KEY;
  if (!key || FIXTURES) throw Object.assign(new Error('no JOOBLE_API_KEY secret yet'), { skip: true });
  // The key allows 100 requests a day; one request per city every 3 hours
  // uses 40. Results are reused in between.
  const now = new Date();
  if (!process.env.JOOBLE_FORCE && !(now.getUTCHours() % 3 === 0 && now.getUTCMinutes() < 30)) {
    throw Object.assign(new Error('refreshed every 3 hours'), { keep: true });
  }
  const jobs = [];
  for (const location of src.locations) {
    for (const keywords of [src.keywords.join(', ')]) {
      const opts = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': UA },
        body: JSON.stringify({ keywords, location }),
      };
      // Keys are issued per Jooble country site; try Morocco's, then the main one.
      let res = await fetch(`${src.endpoint}${key}`, opts);
      if (!res.ok) res = await fetch(`https://jooble.org/api/${key}`, opts);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      for (const j of data.jobs || []) jobs.push({ ...j, _loc: location });
    }
  }
  return JSON.stringify({ jobs });
}

const str = (v) => (v == null ? '' : typeof v === 'object' ? (v['#text'] ?? '') : String(v));
const day = (v) => {
  const d = new Date(v);
  return isNaN(d) ? '' : d.toISOString().slice(0, 10);
};

function make(src, o) {
  const title = stripHtml(o.title || '');
  const type = o.type || typeFromTitle(title);
  const field = isTeaching(title) ? 'teaching' : (o.field || src.field || 'other');
  const cities = cityOf(`${title} ${o.region || ''} ${(o.tags || []).join(' ')} ${o.summary || ''}`);
  const region = cities.length ? `Morocco (${cities.join(', ')})` : (o.region || src.region || '');
  return {
    id: `${src.id}-${o.key}`,
    title,
    org: o.org || '',
    region,
    type,
    field,
    tags: (o.tags || []).slice(0, 6),
    deadline: o.deadline || '',
    posted: o.posted || '',
    url: o.url,
    applyUrl: '',
    summary: o.summary || '',
    source: src.id,
  };
}

const parsers = {
  inspire(src, text) {
    const data = JSON.parse(text);
    return (data.hits?.hits || []).map(fromInspire);
  },

  rss(src, text) {
    const doc = xml.parse(text);
    let items = doc?.rss?.channel?.item || doc?.feed?.entry || [];
    if (!Array.isArray(items)) items = [items];
    return items.map((it) => {
      const link = typeof it.link === 'object' ? it.link['@_href'] || str(it.link) : str(it.link);
      const desc = str(it.description || it.summary || it.content);
      const cats = [].concat(it.category || []).map(str).filter(Boolean);
      return make(src, {
        tags: cats,
        key: str(it.guid) || link,
        title: str(it.title),
        org: str(doc?.rss?.channel?.title).replace(/^Jobs at (the )?/i, '').replace(/\s*\|.*$/, ''),
        url: link,
        summary: snippet(desc),
        deadline: deadlineFromText(stripHtml(desc)),
        posted: day(str(it.pubDate || it.published || it.updated)),
      });
    });
  },

  remotive(src, text) {
    const data = JSON.parse(text);
    return (data.jobs || []).map((j) => make(src, {
      key: j.id, title: j.title, org: j.company_name, region: `Remote (${j.candidate_required_location || 'anywhere'})`,
      url: j.url, tags: j.tags, summary: snippet(j.description), posted: day(j.publication_date),
    }));
  },

  arbeitnow(src, text) {
    const data = JSON.parse(text);
    return (data.data || []).map((j) => make(src, {
      key: j.slug, title: j.title, org: j.company_name, region: j.remote ? `Remote / ${j.location}` : j.location,
      url: j.url, tags: j.tags, summary: snippet(j.description), posted: j.created_at ? day(j.created_at * 1000) : '',
    }));
  },

  remoteok(src, text) {
    const data = JSON.parse(text);
    return data.filter((j) => j && j.id && j.position).map((j) => make(src, {
      key: j.id, title: j.position, org: j.company, region: `Remote (${j.location || 'anywhere'})`,
      url: j.url, tags: j.tags, summary: snippet(j.description), posted: day(j.date),
    }));
  },

  himalayas(src, text) {
    const data = JSON.parse(text);
    return (data.jobs || []).map((j) => make(src, {
      key: j.guid || j.applicationLink, title: j.title, org: j.companyName,
      region: `Remote (${(j.locationRestrictions || []).join(', ') || 'anywhere'})`,
      url: j.applicationLink || j.guid, tags: j.categories, summary: snippet(j.excerpt || j.description),
      posted: j.pubDate ? day(j.pubDate * 1000) : '',
    }));
  },

  jooble(src, text) {
    const data = JSON.parse(text);
    return (data.jobs || []).map((j) => make(src, {
      key: j.id || j.link, title: j.title, org: j.company, region: `${j.location || j._loc}, Morocco`,
      url: j.link, tags: [j.type].filter(Boolean), summary: snippet(j.snippet), posted: day(j.updated),
    }));
  },

  jobicy(src, text) {
    const data = JSON.parse(text);
    return (data.jobs || []).map((j) => make(src, {
      key: j.id, title: j.jobTitle, org: j.companyName, region: `Remote (${j.jobGeo || 'anywhere'})`,
      url: j.url, tags: [].concat(j.jobIndustry || [], j.jobType || []), summary: snippet(j.jobExcerpt || j.jobDescription),
      posted: day(j.pubDate),
    }));
  },

  themuse(src, text) {
    const data = JSON.parse(text);
    return (data.results || []).map((j) => make(src, {
      key: j.id, title: j.name, org: j.company?.name, region: (j.locations || []).map((l) => l.name).join(', '),
      url: j.refs?.landing_page, tags: (j.categories || []).map((c) => c.name).concat((j.levels || []).map((l) => l.name)),
      summary: snippet(j.contents), posted: day(j.publication_date),
    }));
  },

  greenhouse(src, text) {
    const data = JSON.parse(text);
    return (data.jobs || []).map((j) => make(src, {
      key: j.id, title: j.title, org: src.name.split(' - ')[0], region: j.location?.name || 'Remote',
      url: j.absolute_url, posted: day(j.updated_at),
    }));
  },
};

async function previous() {
  // Keep "first seen" dates across runs by reading the currently deployed data.
  const base = process.env.PAGES_URL;
  if (!base || FIXTURES) return new Map();
  try {
    const res = await fetch(new URL('data/opportunities.json', base.endsWith('/') ? base : base + '/'));
    if (!res.ok) return new Map();
    const old = await res.json();
    return new Map((old.items || []).map((i) => [i.id, i]));
  } catch {
    return new Map();
  }
}

async function main() {
  const { sources } = JSON.parse(await readFile(new URL('../sources.json', import.meta.url), 'utf8'));
  const curated = JSON.parse(await readFile(new URL('../src/data/curated.json', import.meta.url), 'utf8'));
  const prev = await previous();
  const now = new Date().toISOString();

  const status = [];
  const all = [];
  await Promise.all(sources.map(async (src) => {
    const t0 = Date.now();
    try {
      const text = await getText(src);
      let items = parsers[src.kind](src, text).filter((i) => i.title && i.url);
      const raw = items.length;
      if (raw === 0) console.log(`[debug] ${src.id}: no items; response starts with: ${text.slice(0, 160).replace(/\s+/g, ' ')}`);
      if (src.filter) items = items.filter((i) => isRelevant(`${i.title} ${(i.tags || []).join(' ')}`));
      all.push(...items);
      status.push({ id: src.id, name: src.name, url: src.url, ok: true, count: items.length, raw, ms: Date.now() - t0 });
    } catch (err) {
      if (err.keep) {
        const kept = [...prev.values()].filter((i) => i.source === src.id);
        all.push(...kept);
        status.push({ id: src.id, name: src.name, url: '', ok: true, count: kept.length, note: err.message });
        return;
      }
      if (err.skip) {
        status.push({ id: src.id, name: src.name, url: '', ok: true, count: 0, note: err.message });
        return;
      }
      // Reuse yesterday's records for this source so one outage doesn't empty it.
      const kept = [...prev.values()].filter((i) => i.source === src.id);
      all.push(...kept);
      status.push({ id: src.id, name: src.name, url: src.url, ok: false, count: kept.length, error: String(err.message || err), ms: Date.now() - t0 });
    }
  }));

  curated.forEach((c, n) => all.push({
    id: `curated-${n}`, title: c.title, org: c.org, region: c.region, type: c.type, field: c.field,
    tags: [], deadline: c.deadline, posted: '', url: c.url, applyUrl: '', summary: c.note, source: 'curated',
  }));
  status.push({ id: 'curated', name: 'Hand-picked fellowships', ok: true, count: curated.length });

  // De-duplicate by URL and by title+org.
  const seen = new Set();
  const items = [];
  for (const i of all) {
    const k1 = i.url;
    const k2 = `${i.title.toLowerCase()}|${(i.org || '').toLowerCase()}`;
    if (seen.has(k1) || seen.has(k2)) continue;
    seen.add(k1); seen.add(k2);
    i.firstSeen = prev.get(i.id)?.firstSeen || now;
    items.push(i);
  }

  // Drop anything whose deadline passed more than a day ago.
  const cutoff = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
  const open = items.filter((i) => !i.deadline || i.deadline >= cutoff);

  await mkdir(OUT_DIR, { recursive: true });
  await writeFile(new URL('opportunities.json', OUT_DIR), JSON.stringify({ updated: now, count: open.length, items: open }));
  await writeFile(new URL('status.json', OUT_DIR), JSON.stringify({ updated: now, sources: status.sort((a, b) => a.name.localeCompare(b.name)) }, null, 1));

  const bad = status.filter((s) => !s.ok);
  console.log(`Wrote ${open.length} opportunities from ${status.length - bad.length}/${status.length} sources.`);
  for (const s of status) console.log(`${s.ok ? 'ok ' : 'ERR'} ${String(s.count).padStart(4)}/${String(s.raw ?? '-').padStart(4)}  ${s.name}${s.error ? '  -> ' + s.error : ''}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
