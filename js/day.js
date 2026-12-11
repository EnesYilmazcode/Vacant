// One room, one date: the classes that meet in it, and what the screen is
// allowed to say about that day.
//
// Split out of the screen for the same reason js/claim.js is. The room screen
// draws a day and makes one sentence about it, the sentence is the half that is
// wrong in the expensive direction, and neither half could be checked without a
// browser while both lived in js/app.js.
//
// Pure. A room, a date and the term's own tables in; intervals and a sentence
// out. No app state, no Date, no DOM.

import { activeSessions } from './engine.js';
import { clock, isoDate } from './state.js';

// One class in one room on one day. Unlike blocksOn this does NOT merge: two
// classes back to back are two things a reader wants to see named, and the grid
// has room to draw them as two.
export function classesOn(room, date, sessions, courses) {
  const active = activeSessions(sessions, isoDate(date));
  const day = date.getDay();
  const seen = new Set();
  const out = [];
  for (const b of room.busy ?? []) {
    if (Number(b[0]) !== day) continue;
    if (active && b[3] !== undefined && active[b[3]] === false) continue;
    const [, from, to] = b;
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) continue;
    const course = Number.isInteger(b[4]) && b[4] >= 0 ? (courses?.[b[4]] ?? null) : null;
    const key = `${from}|${to}|${course ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ from, to, course });
  }
  out.sort((a, b) => a.from - b.from || a.to - b.to);
  return out;
}

// The same day merged, which is the shape a sentence about free time reads.
// Overlaps become one block and back-to-back classes stay two.
//
// The DATE decides both halves, not today's weekday. The mask matters as much
// as the weekday: the term runs three sessions and 19 of 425 rooms have a
// different Monday either side of the 2026-10-19 boundary, 108 of the 2,975
// room-days in a week.
export function blocksOn(room, date, sessions) {
  const active = activeSessions(sessions, isoDate(date));
  const day = date.getDay();
  const raw = [];
  for (const b of room.busy ?? []) {
    if (Number(b[0]) !== day) continue;
    if (active && b[3] !== undefined && active[b[3]] === false) continue;
    const [, s, e] = b;
    if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) continue;
    raw.push([s, e]);
  }
  raw.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const b of raw) {
    const last = merged[merged.length - 1];
    if (last && b[0] < last[1]) last[1] = Math.max(last[1], b[1]);
    else merged.push([...b]);
  }
  return merged;
}

// The one line at the top of the room screen for a date nobody is standing in.
//
// claimFor is the only thing on that screen that talks about now, so on another
// day it stops: no window, no walk, no "yours for", because none of those are a
// fact about Tuesday. What is left is the shape of the day.
//
// The mask alone cannot see that shape. An empty busy list means two different
// things, the room has nothing that weekday or the schedule does not reach the
// date at all, so reading only the mask put "First class 10:05am" on Veterans
// Day and "No class Tue Dec 15" inside finals week. Order and words follow
// refusalFor() and resolveState(): two screens that reach this verdict by their
// own routes drift, and the day they drift the room screen names a class on a
// date the question screen refuses on.
export function dayClaim({ closed, blocks = [], calendar, inTerm, term }) {
  if (calendar?.exams) return { head: 'Finals week, exam rooms are not published', sub: '' };
  if (inTerm === false) return { head: `${term ?? 'This term'} does not cover this day`, sub: '' };
  if (calendar?.buildingsClosed) {
    return { head: calendar.name ? `${calendar.name}, campus is closed` : 'Campus is closed', sub: '' };
  }
  // Autumn Break has open doors and no classes, which is the best day of the
  // term for this app, so it must not be dressed as a closure.
  if (calendar?.noClasses) return { head: calendar.name ? `${calendar.name}, no classes` : 'No classes', sub: '' };
  if (closed) return { head: 'Closed', sub: '' };
  // No date in any of these. The grid heading five lines below already names
  // the day the sentence is about.
  const first = blocks[0];
  return first ? { head: `First class ${clock(first[0])}`, sub: '' } : { head: 'No class', sub: '' };
}

// Where a room stands at one minute, read off the merged blocks and the door.
// `usable` is the time it is really yours: until the next class less 15
// minutes for the people who arrive early, or until the building locks.
export const EARLY = 15;

export function roomNow(blocks, hours, nowMin) {
  if (hours === null) return { kind: 'closed', today: true, free: 0 };
  if (!Array.isArray(hours)) return { kind: 'unknown', free: 0 };
  const [open, close] = hours;
  if (nowMin < open) return { kind: 'closed', opens: open, free: 0 };
  if (nowMin >= close) return { kind: 'closed', free: 0 };
  let at = nowMin;
  let moved = true;
  while (moved) {
    moved = false;
    for (const [s, e] of blocks) {
      if (s <= at && e > at) {
        at = e;
        moved = true;
      }
    }
  }
  if (at > nowMin) return at >= close ? { kind: 'closed', free: 0 } : { kind: 'busy', at, free: 0 };
  let next = close;
  for (const [s] of blocks) if (s > nowMin && s < next) next = s;
  const byClass = next < close;
  return { kind: 'free', until: next, byClass, free: next - nowMin, usable: next - (byClass ? EARLY : 0) - nowMin };
}

// The best room and its backups. A room needs an hour it can really use;
// the score is that time, counted up to three hours, less four minutes for
// every minute of walking. One room per building, so the choices differ.
// With nothing that long, the longest free rooms stand in.
export function pickBest(rows, { min = 60, cap = 180, perWalk = 4, limit = 4 } = {}) {
  const free = rows.filter((r) => r.status.kind === 'free' && r.status.usable > 0);
  const long = free
    .filter((r) => r.status.usable >= min)
    .map((r) => ({ ...r, score: Math.min(r.status.usable, cap) - perWalk * r.walk }))
    .sort((a, b) => b.score - a.score || b.status.usable - a.status.usable || a.walk - b.walk);
  const pool = long.length
    ? long
    : [...free].sort((a, b) => b.status.usable - a.status.usable || a.walk - b.walk);
  const seen = new Set();
  const out = [];
  for (const r of pool) {
    if (seen.has(r.building)) continue;
    seen.add(r.building);
    out.push(r);
    if (out.length === limit) break;
  }
  return out;
}

// The stretches inside the door's hours with no class, at least `min` long.
export function freeStretches(blocks, hours, min = 30) {
  if (!Array.isArray(hours)) return [];
  const [open, close] = hours;
  const out = [];
  let at = open;
  for (const [s, e] of blocks) {
    if (Math.min(s, close) - at >= min) out.push([at, Math.min(s, close)]);
    at = Math.max(at, e);
  }
  if (close - at >= min) out.push([at, close]);
  return out;
}

// A room's day at a glance: where its classes sit between 7 AM and 10 PM, or
// the building's own hours when they are wider, as fractions of that span.
export function dayStrip(blocks, hours, nowMin) {
  const from = Math.min(7 * 60, Array.isArray(hours) ? hours[0] : 7 * 60);
  const to = Math.max(22 * 60, Array.isArray(hours) ? Math.min(hours[1], 24 * 60) : 22 * 60);
  const span = to - from;
  const at = (m) => Math.min(1, Math.max(0, (m - from) / span));
  const busy = blocks.filter(([s, e]) => e > from && s < to).map(([s, e]) => [at(s), at(e)]);
  const shut = [];
  if (hours === null) shut.push([0, 1]);
  else if (Array.isArray(hours)) {
    if (hours[0] > from) shut.push([0, at(hours[0])]);
    if (hours[1] < to) shut.push([at(hours[1]), 1]);
  }
  const now = nowMin >= from && nowMin <= to ? at(nowMin) : null;
  return { busy, shut, now };
}
