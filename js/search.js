// Fuzzy building search: word prefixes, typos, initials, hidden aliases and a
// room number. Pure, so the ranking can be tested without a page.
import { shortName, spoken } from './buildings.js';

// What students type that is not in the name. Keyed by building code.
export const ALIASES = {
  279: ['cse', 'computer science'],
  '053': ['chemistry'],
  144: ['psych'],
  1025: ['tfma', 'theater'],
  '004': ['18th'],
  '072': ['ecb'],
  339: ['uni hall'],
  298: ['ag eng'],
  '003': ['ag admin'],
  '037': ['languages'],
};

// Damerau-Levenshtein, optimal string alignment.
export function editDistance(a, b) {
  const m = a.length;
  const n = b.length;
  const d = [];
  for (let i = 0; i <= m; i++) d[i] = [i];
  for (let j = 0; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[m][n];
}

const ROOM_TOKEN = /^(\d{1,4}[a-z]?|[a-z]\d{2,4})$/;

// "enarson 3" -> name tokens ["enarson"] and the room token "3".
export function parseQuery(q) {
  const toks = String(q ?? '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(' ').filter(Boolean);
  const room = toks.find((t) => ROOM_TOKEN.test(t) && /\d/.test(t)) ?? null;
  return { room, names: toks.filter((t) => t !== room), any: toks.length > 0 };
}

// A room number matches its prefix, with or without the leading zeros.
export const roomMatches = (n, tok) => {
  const num = String(n ?? '').toLowerCase();
  return num.startsWith(tok) || num.replace(/^0+/, '').startsWith(tok.replace(/^0+/, ''));
};

// Score one building against the name tokens, or null when a token misses.
// `hl` is character ranges into spoken(name) to underline.
export function matchBuilding({ code, name, short }, toks) {
  const said = spoken(name);
  const text = `${said} ${shortName(name)}`.toLowerCase();
  const words = [];
  text.replace(/[a-z0-9]+/g, (w, i) => {
    words.push({ w, i });
    return w;
  });
  const ab = String(short ?? '').toLowerCase();
  const aliases = ALIASES[code] ?? [];
  if (toks.length === 1 && ab && toks[0] === ab) return { score: 1000, hl: [] };
  let total = 0;
  const hl = [];
  for (const t of toks) {
    let best = 0;
    let bh = null;
    for (const { w, i } of words) {
      if (w.startsWith(t)) {
        const s = 100 - (i === 0 ? 0 : 4) + (w === t ? 6 : 0);
        if (s > best) {
          best = s;
          bh = [i, i + t.length];
        }
      } else if (t.length >= 4) {
        const lim = t.length >= 6 ? 2 : 1;
        const d = Math.min(editDistance(t, w.slice(0, t.length)), editDistance(t, w));
        if (d <= lim && 70 - 12 * d > best) {
          best = 70 - 12 * d;
          bh = [i, i + Math.min(w.length, t.length + 1)];
        }
      }
    }
    if (!best && ab && ab.startsWith(t)) best = 92;
    if (!best && aliases.some((a) => a.split(' ').some((x) => x.startsWith(t)))) best = 85;
    if (!best && t.length >= 2 && words.map((x) => x.w[0]).join('').startsWith(t)) best = 60;
    if (!best && t.length >= 3) {
      const k = text.indexOf(t);
      if (k >= 0) {
        best = 45;
        bh = [k, k + t.length];
      }
    }
    if (!best) return null;
    total += best;
    // Only ranges inside the spoken name can be drawn.
    if (bh && bh[0] < said.length) hl.push([bh[0], Math.min(bh[1], said.length)]);
  }
  return { score: total / toks.length, hl };
}

// The name cut into runs, marked where a match landed.
export function segments(text, hl = []) {
  const on = new Array(text.length).fill(false);
  for (const [a, z] of hl) for (let i = a; i < z && i < text.length; i++) on[i] = true;
  const out = [];
  for (let i = 0; i < text.length; i++) {
    const last = out[out.length - 1];
    if (last && last.on === on[i]) last.t += text[i];
    else out.push({ t: text[i], on: on[i] });
  }
  return out;
}
