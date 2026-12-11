// One room's day as a calendar: an hour grid, classes as neutral blocks, free
// stretches as red ones, and a line at now. Pure markup from explicit inputs.
import { blocksOn, classesOn, freeStretches } from './day.js';
import { timeBare } from './state.js';

export const HOUR_PX = 64;
const TOP = 10;
const MIN_BLOCK = 24;

const esc = (value) => String(value ?? '').replace(
  /[&<>"]/g,
  (c) => `&${{ '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot' }[c]};`,
);

export const hourLabel = (h) => (h % 24 === 12 ? '12 PM' : `${h % 12 || 12} ${h % 24 < 12 ? 'AM' : 'PM'}`);

// Which hours the grid shows. Today starts an hour before now; another day
// starts at seven or at the first thing on it, whichever is earlier.
export function gridHours({ hours, classes, nowMin, isToday }) {
  const opens = Array.isArray(hours) ? hours[0] : Infinity;
  const first = Math.min(opens, ...classes.map((c) => c.from));
  const last = Math.max(Array.isArray(hours) ? hours[1] : 0, ...classes.map((c) => c.to), 22 * 60);
  const end = Math.min(24, Math.ceil(last / 60));
  const start = isToday
    ? Math.max(Math.min(7, Math.floor(first / 60)), Math.min(Math.floor(nowMin / 60) - 1, end - 4))
    : Math.min(7, Number.isFinite(first) ? Math.floor(first / 60) : 7);
  return { start: Math.max(0, start), end };
}

// `closed` is a sentence when the whole day is shut (a holiday, finals, a
// locked building); the grid then holds one block saying so.
export function dayGridHtml(room, date, schedule, { hours, nowMin, isToday, closed = null }) {
  const classes = closed ? [] : classesOn(room, date, schedule.sessions, schedule.courses);
  const { start, end } = gridHours({ hours: closed ? null : hours, classes, nowMin, isToday });
  const y = (min) => TOP + ((min - start * 60) / 60) * HOUR_PX;
  const lo = start * 60;
  const hi = end * 60;

  const marks = [];
  for (let h = start; h <= end; h++) {
    marks.push(`<span class="g-h" style="top:${y(h * 60) - 8}px">${hourLabel(h)}</span>`,
      `<span class="g-l" style="top:${y(h * 60)}px"></span>`);
  }

  const box = (from, to, kind, title, time) => {
    const a = Math.max(from, lo);
    const z = Math.min(to, hi);
    if (z <= a) return '';
    const top = y(a) + 2;
    const height = Math.max(MIN_BLOCK, y(z) - y(a) - 4);
    return `<div class="g-b ${kind}" style="top:${top}px;height:${height}px"><b>${esc(title)}</b>${time ? `<span>${esc(time)}</span>` : ''}</div>`;
  };

  const blocks = [];
  if (closed) {
    blocks.push(box(lo, hi, 'shut', closed, ''));
  } else {
    for (const c of classes) blocks.push(box(c.from, c.to, 'cls', c.course ?? 'Booked', `${timeBare(c.from)} to ${timeBare(c.to)}`));
    for (const [s, e] of freeStretches(blocksOn(room, date, schedule.sessions), hours)) {
      blocks.push(box(s, e, 'free', 'Free', `${timeBare(s)} to ${timeBare(e)}`));
    }
  }

  const now = isToday && nowMin >= lo && nowMin <= hi
    ? `<div class="g-now" style="top:${y(nowMin)}px" aria-hidden="true"></div>`
    : '';
  return `<div class="grid" style="height:${y(hi) + 24}px">${marks.join('')}${blocks.join('')}${now}</div>`;
}
