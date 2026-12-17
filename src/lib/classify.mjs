// Shared by the server-side fetcher and the in-browser live refresh.

const INSPIRE_RANKS = {
  POSTDOC: 'postdoc',
  PHD: 'phd',
  MASTER: 'master',
  UNDERGRADUATE: 'internship',
  VISITOR: 'fellowship',
  JUNIOR: 'job',
  SENIOR: 'job',
  STAFF: 'job',
};

export const TYPES = ['postdoc', 'phd', 'master', 'fellowship', 'job', 'internship'];

export function typeFromTitle(title = '') {
  const t = title.toLowerCase();
  if (/\b(intern(ship)?|summer student|traineeship|stage|stagiaire|pfe)\b/.test(t)) return 'internship';
  if (/\b(fellowship|scholarship|bursary|bourse)\b/.test(t)) return 'fellowship';
  if (/post-?doc|postdoctoral|research associate|research fellow\b|research assistant professor/.test(t)) return 'postdoc';
  if (/\bph\.? ?d\b|doctoral (student|candidate|position|researcher)|studentship|doktorand|doctorant|doctorat|th[eè]se/.test(t)) return 'phd';
  if (/\bmaster'?s?\b|\bm\.?sc\b/.test(t)) return 'master';
  return 'job';
}

export function isTeaching(title = '') {
  return /\b(lecturer|teacher|teaching|instructor|tutor|professor of practice|educator|enseignant|enseignante|professeur|formateur|formatrice)\b/i.test(title);
}

// Keeps general job boards to things that fit a physics PhD with ML skills.
export function isRelevant(text = '') {
  return /(data scien|machine learning|\bml\b|deep learning|\bai\b|artificial intelligence|physic|research scien|quantitative|quant\b|data analy|statistic|python|scientific comput|simulation|computer vision|nlp|llm|teacher|tutor|lecturer|stem|donn[ée]es|informatique|ing[ée]nieur|enseignant|professeur|formateur|physique|math[ée]matique|chercheur|recherche|doctorat|analyste|statisticien|intelligence artificielle|d[ée]veloppeur|\bia\b)/i.test(text);
}

export function stripHtml(html = '') {
  return String(html)
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

export function snippet(html, n = 260) {
  const s = stripHtml(html);
  return s.length > n ? s.slice(0, n).replace(/\s\S*$/, '') + '…' : s;
}

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

// Finds "Closing Date: 15 Dec 2026"-style deadlines in a description.
export function deadlineFromText(text = '') {
  const m = String(text).match(/(?:closing date|deadline|apply by|closes)[^0-9]{0,20}(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?\s+(\d{4})/i);
  if (!m) return '';
  const mon = MONTHS[m[2].toLowerCase()];
  if (mon === undefined) return '';
  const d = new Date(Date.UTC(+m[3], mon, +m[1]));
  return isNaN(d) ? '' : d.toISOString().slice(0, 10);
}

export function fromInspire(hit) {
  const md = hit.metadata || {};
  const ranks = md.ranks || [];
  let type = ranks.map((r) => INSPIRE_RANKS[r]).find(Boolean) || typeFromTitle(md.position);
  // A rank list like ["POSTDOC","JUNIOR"] should read as postdoc.
  if (ranks.includes('POSTDOC')) type = 'postdoc';
  const inst = (md.institutions || []).map((i) => i.value).filter(Boolean).join(', ');
  const ext = (md.urls || [])[0]?.value;
  return {
    id: `inspire-${hit.id}`,
    title: md.position || 'Untitled position',
    org: inst,
    region: (md.regions || []).join(', '),
    type,
    field: isTeaching(md.position) ? 'teaching' : 'physics',
    tags: [...(md.arxiv_categories || []), ...(md.accelerator_experiments || []).map((e) => e.name)].slice(0, 6),
    deadline: md.deadline_date || '',
    posted: (hit.created || '').slice(0, 10),
    url: `https://inspirehep.net/jobs/${hit.id}`,
    applyUrl: ext || '',
    summary: snippet(md.description),
    source: 'inspire',
  };
}

// Moroccan cities the user follows; matched in title, region, tags and summary.
export const CITIES = {
  Rabat: /\brabat\b|t[ée]mara|agdal|hay riad/i,
  'Salé': /\bsal[ée]\b|technopolis/i,
  'Kénitra': /k[ée]nitra/i,
  Casablanca: /casablanca|\bcasa\b|mohammedia|bouskoura|nouaceur/i,
  Tanger: /tanger|tangier|tetouan|t[ée]touan/i,
};

export function cityOf(text = '') {
  return Object.keys(CITIES).filter((c) => CITIES[c].test(text));
}
