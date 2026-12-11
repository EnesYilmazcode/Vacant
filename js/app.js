// Vacant. The campus map with the best room on it, a search, and a page for
// each building and each room.
//
// Boot order. Nothing may be inserted above step 5 that waits on a network or
// on a position, because the first paint is what the app is judged on:
//
//   1  shell and map paint out of index.html         no network, no fix
//   2  read data/current.json -> term code
//   3  parse rooms-<term>.json and the term's building slice
//   4  getCurrentPosition, started at step 2 so the two waits overlap
//   5  fix arrives -> pick the best room -> paint the panel
//
// The flyover is the LOADING STATE, not a gate.

import { toGrid, toLonLat } from './campus.js';
import { overlayForDate } from '../scripts/lib/club-occupancy.mjs';
import { STRIP_FROM, STRIP_TO, blocksOn, dayClaim, dayStrip, pickBest, roomNow } from './day.js';
import { activeSessions, calendarOn, distanceMetres, walkMetres, walkMinutes } from './engine.js';
import { createRouter, decodeWalkGraph } from './route.js';
// The deadline every request on the path to a first answer shares.
import { NETWORK_TIMEOUT_MS } from './firstrun.js';
import { safeDel, safeGet, safeSet } from './storage.js';
import { KEY_ORIGIN, NO_WALK_OVAL, locate, offCampus, ovalOrigin } from './location.js';
import { fetchJson, parsedIndex } from './data-loader.js';
import { hoursFor as buildingHoursFor, pickHoursTerm, spoken } from './buildings.js';
import { dayGridHtml } from './room-calendar.js';
import { matchBuilding, parseQuery, roomMatches, segments } from './search.js';
import { doorAt, rankStudySpaces } from './study.js';
import { fetchLibraryRooms, libraryTime, rankLibraryRooms } from './library-rooms.js';
import {
  clockIsPinned,
  closedDayFor,
  createWatch,
  diagnosticsBlock,
  followAction,
  followFix,
  looseFix,
  standInDate,
  inTermOn,
  isoDate,
  nextOpening,
  now as clockNow,
  pinClock,
  resolveState,
  roomPhrase,
  roomsPerBuilding,
  staleness,
  timeOf,
} from './state.js';
import {
  FLYOVER_SPAN,
  SETTLED_SPAN,
  attachGestures,
  buildBasemap,
  createFrameLoop,
  drawFrame,
  drawGlow,
  drawPin,
  drawTarget,
  drawYou,
  fitPair,
  footprintFor,
  makeView,
  panBy,
  pixelsPerGridFor,
  unproject,
  watchScheme,
  zoomBy,
} from './map.js';
import { bandFor, sideFor } from './sheet.js';

const BASE = new URL('.', import.meta.url).pathname.replace(/js\/$/, '');

// Finder shares this origin, so the prefix is not optional.
const KEY_PICK = 'vacant.lastPick';

// A picked building is a point in the middle of a footprint; half a footprint
// keeps the accuracy ring off a choice the user made on purpose.
const PICKED_ACCURACY_M = 50;

// Where campus is, as a fraction of the map's box: the room-weighted centroid
// of the buildings that hold ranked classrooms.
const CORE_X = 0.661;
const CORE_Y = 0.5;

// The three libraries whose group rooms can be booked live.
const LIBRARY_PORTAL = 'https://libraryroombooking.cloud.osu.edu/';

// index.html reloads a page whose app.js does not set this. See the note there.
window.vacantShell = 'd';

const $ = (id) => document.getElementById(id);

const state = {
  campus: null,
  basemap: null,
  view: null,
  userMoved: false,
  // A finger is down on a list. A fix landing then moves the dot and nothing else.
  dragging: false,
  rooms: null,
  classRooms: null,
  roomEvents: null,
  buildings: null,
  counts: null,
  shorts: null,
  hours: null,
  hoursTerm: null,
  hoursSlug: null,
  current: null,
  origin: null,
  dev: false,
  accuracy: null,
  originIsGuess: true,
  // The best room and its three backups, as painted on the home panel.
  best: [],
  // What the map lights: { id, building }.
  selected: null,
  mapless: false,
  settled: false,
  ready: false,
  rankable: false,
  situation: null,
  study: [],
  query: '',
  picking: false,
  pickPoint: null,
  includeLocation: false,
  screen: 'home',
  dayOffset: 0,
  roomId: null,
  buildingCode: null,
};

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => `&${{ '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot' }[c]};`);

const say = (text) => {
  $('say').textContent = text;
};

function focusHeading(el) {
  if (!el) return;
  el.setAttribute('tabindex', '-1');
  el.focus({ preventScroll: true, focusVisible: false });
}

// ---------------------------------------------------------------- the map

let flyoverStart = 0;
let lastSize = { w: 0, h: 0, dpr: 0 };
const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

// Assigning canvas.width resets the backing store even when unchanged, so it
// happens only when the size does.
function surface() {
  const c = $('map');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = c.clientWidth;
  const h = c.clientHeight;
  if (w !== lastSize.w || h !== lastSize.h || dpr !== lastSize.dpr) {
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
    lastSize = { w, h, dpr };
  }
  return c.getContext('2d');
}

// js/install.js writes the rail's height on the body.
const railHeight = () => parseFloat(document.body.style.getPropertyValue('--bar-h')) || 0;

const splitQuery = globalThis.matchMedia?.('(min-width: 900px) and (hover: hover) and (pointer: fine)');
const desktop = () => splitQuery?.matches === true;
let remPx = 0;
const rootRem = () =>
  remPx || (remPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16);

// How much of the screen the home panel covers, measured when it is painted
// rather than in the frame loop.
let panelPx = 0;
function measurePanel() {
  const list = $('rows');
  panelPx = list && !$('home').hidden ? Math.max(0, window.innerHeight - list.getBoundingClientRect().top) : 0;
}

function viewport() {
  const width = lastSize.w || window.innerWidth;
  const height = lastSize.h || window.innerHeight;
  const split = desktop();
  return {
    width,
    height,
    band: bandFor(height, split ? 0 : panelPx, railHeight(), split),
    right: sideFor(width, rootRem(), split),
    dpr: lastSize.dpr || Math.min(window.devicePixelRatio || 1, 2),
  };
}

// One frame, and whether there needs to be another. Only the flyover asks for
// the next frame on its own; everything else calls frames.wake().
function render(now) {
  if (!state.basemap) return false;
  const ctx = surface();
  const vp = viewport();

  if (!state.settled && state.campus) {
    const t = reduceMotion ? 0 : (now - flyoverStart) / 1000;
    const g = state.campus.grid;
    state.view = makeView({
      cx: g * (CORE_X + Math.sin(t * 0.055) * 0.035),
      cy: g * (CORE_Y + Math.cos(t * 0.043) * 0.035),
      span: FLYOVER_SPAN + Math.sin(t * 0.05) * 0.02,
      rotation: reduceMotion ? 0 : Math.sin(t * 0.028) * 0.05,
    });
  }
  if (!state.view) return false;

  drawFrame(ctx, state.basemap, state.view, vp);

  const you = state.origin && state.campus ? toGrid([state.origin.lon, state.origin.lat], state.campus) : null;

  if (state.selected && state.campus) {
    const b = state.buildings?.[state.selected.building];
    const target = b ? toGrid([b.lon, b.lat], state.campus) : null;
    // The room's building as a solid red block; the flat outline only when the
    // map has no block for that code.
    const lit = drawGlow(ctx, { chosen: state.selected.building }, state.basemap, state.view, vp);
    drawTarget(
      ctx,
      {
        footprint: lit ? null : footprintFor(state.campus, state.selected.building, target),
        from: you,
        to: target,
      },
      state.basemap,
      state.view,
      vp,
    );
  }

  drawYou(ctx, { at: you, accuracyM: state.accuracy ?? 0, guess: state.originIsGuess }, state.basemap, state.view, vp);

  if (state.pickPoint && state.campus) {
    drawPin(ctx, { at: toGrid([state.pickPoint.lon, state.pickPoint.lat], state.campus) }, state.basemap, state.view, vp);
  }

  return !state.settled && Boolean(state.campus) && !reduceMotion;
}

const frames = createFrameLoop((cb) => requestAnimationFrame(cb), render);

function settle() {
  state.settled = true;
  $('map').classList.add('settled');
  frames.wake();
  if (!state.origin || !state.campus || !state.basemap || state.userMoved) return;
  const [cx, cy] = toGrid([state.origin.lon, state.origin.lat], state.campus);
  state.view = makeView({ cx, cy, span: SETTLED_SPAN, rotation: 0 });
}

// Put you and the building on screen together, until a finger moves the map.
function frame(code) {
  frames.wake();
  if (!state.basemap || !state.campus || state.userMoved || !state.origin) return;
  const b = state.buildings?.[code];
  if (!b || !Number.isFinite(b.lat) || !Number.isFinite(b.lon)) return;
  const you = toGrid([state.origin.lon, state.origin.lat], state.campus);
  const target = toGrid([b.lon, b.lat], state.campus);
  state.view = fitPair(you, target, state.basemap, viewport());
}

function target(selected) {
  state.selected = selected;
  if (selected) frame(selected.building);
  else frames.wake();
}

// ---------------------------------------------------------------- answering

const hoursFor = (code, day) => buildingHoursFor(state.hoursTerm, code, day);
const nowMinutes = (d) => d.getHours() * 60 + d.getMinutes();

// Build one date from the class index and the matching Room Matrix snapshot.
// On a Registrar no-class day only class tuples are removed.
function scheduleFor(date, classesSuspended = false) {
  return overlayForDate(state.classRooms, state.roomEvents, {
    date: typeof date === 'string' ? date : isoDate(date),
    classesSuspended,
  });
}

// The date whose schedule answers for this one: itself, or in finals week the
// same weekday from the last week of classes.
const schedDate = (d) => standInDate(d, state.classRooms, state.current);
const finalsWeek = (d) => isoDate(schedDate(d)) !== isoDate(d);

// A room row's day, drawn: classes as blocks, closed hours shaded.
function stripHtml(room, at) {
  const { busy, shut } = dayStrip(blocksOn(room, at, state.rooms.sessions), hoursFor(room.b, at.getDay()), nowMinutes(at));
  const seg = (cls, [a, z]) => `<i class="${cls}" style="left:${(a * 100).toFixed(2)}%;width:${((z - a) * 100).toFixed(2)}%"></i>`;
  return `<span class="strip" aria-hidden="true">${shut.map((x) => seg('x', x)).join('')}${busy.map((x) => seg('c', x)).join('')}</span>`;
}

// One now line down a whole list, through every strip at the same minute.
function nowLine(box) {
  box.querySelector(':scope > .nowline')?.remove();
  const strips = box.querySelectorAll('.strip');
  if (!strips.length) return;
  const m = nowMinutes(clockNow());
  if (m < STRIP_FROM || m > STRIP_TO) return;
  const frame = box.getBoundingClientRect();
  const first = strips[0].getBoundingClientRect();
  const last = strips[strips.length - 1].getBoundingClientRect();
  if (!first.width) return;
  const el = document.createElement('i');
  el.className = 'nowline';
  el.setAttribute('aria-hidden', 'true');
  el.style.left = `${first.left - frame.left + box.scrollLeft + ((m - STRIP_FROM) / (STRIP_TO - STRIP_FROM)) * first.width}px`;
  el.style.top = `${first.top - frame.top + box.scrollTop - 8}px`;
  el.style.height = `${last.bottom - first.top + 16}px`;
  box.append(el);
}
const nowLines = () => ['rows', 'hits', 'b-rows'].forEach((id) => nowLine($(id)));

// The walk to a building from wherever the origin is, in minutes.
const walkCache = new Map();
function walkTo(code) {
  if (walkCache.has(code)) return walkCache.get(code);
  const b = state.buildings?.[code];
  const ok = state.origin && b && Number.isFinite(b.lat) && Number.isFinite(b.lon);
  const metres = ok ? walkMetres(state.origin, b, code, state.walkField) : Infinity;
  const out = { metres, walk: Number.isFinite(metres) ? walkMinutes(metres) : Infinity };
  walkCache.set(code, out);
  return out;
}

// Every room's state at this minute, from today's overlaid schedule.
function statuses(real = clockNow()) {
  const now = schedDate(real);
  const nowMin = nowMinutes(now);
  const day = now.getDay();
  const out = [];
  for (const [id, room] of Object.entries(state.rooms?.rooms ?? {})) {
    const status = roomNow(blocksOn(room, now, state.rooms.sessions), hoursFor(room.b, day), nowMin);
    out.push({ id, building: room.b, n: room.n, status });
  }
  return out;
}

const roomName = (id) => {
  const room = state.rooms?.rooms?.[id] ?? state.classRooms?.rooms?.[id];
  if (!room) return id;
  return `${spoken(state.buildings?.[room.b]?.name ?? '')} ${room.n ?? ''}`.trim();
};

// The same name as markup that can shorten the building and never the number.
const roomNameHtml = (id) => {
  const room = state.rooms?.rooms?.[id];
  if (!room) return esc(roomName(id));
  return `<span class="nb">${esc(spoken(state.buildings?.[room.b]?.name ?? ''))}</span><span class="nn">${esc(room.n ?? '')}</span>`;
};

const buildingName = (code) => {
  const study = state.study.find((s) => s.b === code && !state.counts?.[code]);
  return study ? study.name : spoken(state.buildings?.[code]?.name ?? code);
};

// ---------------------------------------------------------------- home

// The first door to open, for a closed campus.
function firstDoor(now) {
  const opening = nextOpening({
    buildings: state.buildings,
    counts: state.counts,
    hoursFor,
    day: now.getDay(),
    nowMin: nowMinutes(now),
  });
  if (!opening) return null;
  const ahead = (opening.day - now.getDay() + 7) % 7;
  const on = new Date(now.getFullYear(), now.getMonth(), now.getDate() + ahead);
  if (closedDayFor(isoDate(on), state.current, state.rooms)?.state === 'offices-closed') return null;
  return { ...opening, ahead };
}

const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// One short line for whatever the panel has to admit before its rows.
function panelNote(now) {
  const stale = staleness({ now, current: state.current });
  if (stale.level === 'banner') return `Schedule read ${stale.days} days ago`;
  const closed = closedDayFor(isoDate(now), state.current, state.rooms);
  if (closed?.state === 'no-classes') return `${closed.name ?? 'No classes today'}, rooms are quiet`;
  if (state.situation?.note && (now.getDay() === 0 || now.getDay() === 6)) return 'Weekend, doors may be locked';
  if (state.situation?.note) return 'Half-term finals, answers are weaker';
  if (state.mapless) return 'No campus map on this phone yet';
  return '';
}

// Libraries and the Union open now, for a minute the classrooms cannot answer.
function openStudy(now, limit = 3) {
  if (!state.study.length) return [];
  return rankStudySpaces({ spaces: state.study, buildings: state.buildings, origin: state.origin, field: state.walkField, now })
    .open.slice(0, limit);
}

const studyTill = (s) => (s.closesAt == null || s.closesAt >= 1440 + 7 * 60 ? 'all night' : `till ${timeOf(s.closesAt)}`);

function paintHome() {
  const now = clockNow();
  walkCache.clear();
  const rows = [];
  const line = (text, right = '', act = '') =>
    `<${act ? `button type="button" data-act="${act}"` : 'p'} class="line"><span class="n">${esc(text)}</span>${right ? `<span class="s">${esc(right)}</span>` : ''}</${act ? 'button' : 'p'}>`;

  const origin = state.origin?.source === 'picked'
    ? `From ${state.origin.label}`
    : state.originIsGuess ? 'From the Oval' : '';

  let best = [];
  if (state.rankable) {
    const all = statuses(now).map((r) => ({ ...r, walk: walkTo(r.building).walk }));
    best = pickBest(all.filter((r) => Number.isFinite(r.walk)));
  }
  state.best = best;
  const at = schedDate(now);

  const note = state.rankable ? panelNote(now) : '';
  if (note) rows.push(line(note));
  if (state.rankable && finalsWeek(now)) rows.push(line("Finals week, using last week's classes"));
  if (origin) rows.push(line(origin, 'Change', 'pick'));

  if (best.length) {
    const [top, ...alts] = best;
    rows.push(`<button type="button" class="row best ws" data-room="${esc(top.id)}">
      <span class="n rn">${roomNameHtml(top.id)}</span>
      <span class="u">${timeOf(top.status.until)}</span>
      <span class="w">${top.walk} min</span>${stripHtml(state.rooms.rooms[top.id], at)}</button>`);
    for (const r of alts) {
      rows.push(`<button type="button" class="row alt ws" data-room="${esc(r.id)}">
        <span class="n rn">${roomNameHtml(r.id)}</span>
        <span class="u">${timeOf(r.status.until)}</span>
        <span class="w">${r.walk} min</span>${stripHtml(state.rooms.rooms[r.id], at)}</button>`);
    }
    target({ id: top.id, building: top.building });
    say(`${roomName(top.id)}, free till ${timeOf(top.status.until)}, ${top.walk} minute walk.`);
  } else {
    let head;
    let right = '';
    if (!state.rankable) {
      head = state.situation?.heading ?? 'Vacant cannot answer right now';
    } else {
      const door = firstDoor(now);
      const open = Object.keys(state.counts ?? {}).some((code) => {
        const h = hoursFor(code, now.getDay());
        return Array.isArray(h) && nowMinutes(now) >= h[0] && nowMinutes(now) < h[1];
      });
      head = open ? 'No room is free right now' : 'Everything is closed';
      if (!open && door) right = `Opens ${door.ahead ? `${DAY_SHORT[door.day]} ` : ''}${timeOf(door.opensAt)}`;
    }
    rows.push(`<p class="row best none"><span class="n">${esc(head)}</span>${right ? `<span class="u quiet">${esc(right)}</span>` : ''}</p>`);
    for (const s of openStudy(now)) {
      rows.push(`<button type="button" class="row alt" data-code="${esc(s.code)}">
        <span class="n">${esc(s.name)}</span><span class="u">${esc(studyTill(s))}</span><span class="w">${s.walk} min</span></button>`);
    }
    target(null);
    say(right ? `${head}. ${right}.` : `${head}.`);
  }

  const list = $('rows');
  list.innerHTML = rows.join('');
  for (const el of list.querySelectorAll('[data-room]')) el.onclick = () => openRoom(el.dataset.room);
  for (const el of list.querySelectorAll('[data-code]')) el.onclick = () => openBuilding(el.dataset.code);
  list.querySelector('[data-act="pick"]')?.addEventListener('click', openPick);
  measurePanel();
  nowLine(list);
  settle();
  if (best.length) frame(best[0].building);
}

// ---------------------------------------------------------------- search

// The building table with abbreviations, fetched when search opens: 167 KB the
// first answer does not need.
let shortsPending = null;
function loadShorts() {
  if (state.shorts || shortsPending) return shortsPending;
  shortsPending = fetchJson(`${BASE}data/buildings.json`)
    .then((d) => {
      state.shorts = Object.fromEntries(Object.entries(d.buildings).map(([code, b]) => [code, b.short]));
      if (state.screen === 'search') paintSearch();
    })
    .catch(() => {
      /* search keeps working, without the abbreviations */
    });
  return shortsPending;
}

// Everything search can list: the classroom buildings, then the libraries and
// the Union where they are not a classroom building already.
function places(now) {
  const all = statuses(now);
  const byCode = new Map();
  for (const r of all) {
    const list = byCode.get(r.building) ?? [];
    list.push(r);
    byCode.set(r.building, list);
  }
  const out = [];
  const day = now.getDay();
  const nowMin = nowMinutes(now);
  for (const code of Object.keys(state.counts ?? {})) {
    const b = state.buildings?.[code];
    if (!b) continue;
    const rooms = byCode.get(code) ?? [];
    const free = rooms.filter((r) => r.status.kind === 'free').length;
    const h = hoursFor(code, day);
    const openNow = Array.isArray(h) && nowMin >= h[0] && nowMin < h[1];
    let sub = !state.rankable ? '' : free ? `${free} free, open till ${timeOf(h[1])}` : openNow ? 'None free' : Array.isArray(h) && nowMin < h[0] ? `Opens ${timeOf(h[0])}` : 'Closed';
    out.push({ code, name: b.name, said: spoken(b.name), short: state.shorts?.[code] ?? null, rooms, free, sub, hot: free > 0 && state.rankable });
  }
  for (const s of state.study) {
    if (state.counts?.[s.b] || !state.buildings?.[s.b]) continue;
    const door = doorAt(s, now);
    const sub = door.when === 'open' ? `Open ${studyTill(door)}` : door.when === 'before' ? `Opens ${timeOf(door.opensAt)}` : 'Closed';
    out.push({ code: s.b, name: s.name, said: s.name, short: state.shorts?.[s.b] ?? null, rooms: [], free: 0, sub, hot: false });
  }
  return out;
}

function paintSearch() {
  const now = clockNow();
  walkCache.clear();
  const q = parseQuery(state.query);
  const list = places(now);
  // No name typed: nearest first, by the real walk.
  const ranked = q.names.length
    ? list.map((p) => ({ ...p, m: matchBuilding(p, q.names) })).filter((p) => p.m)
      .sort((a, z) => z.m.score - a.m.score || z.free - a.free)
    : list.map((p) => ({ ...p, m: { score: 0, hl: [] } }))
      .sort((a, z) => walkTo(a.code).metres - walkTo(z.code).metres || a.said.localeCompare(z.said));

  let roomHits = [];
  if (q.room && !state.picking) {
    const pool = q.names.length ? ranked.slice(0, 3) : list;
    for (const p of pool) {
      for (const r of p.rooms) {
        if (roomMatches(r.n, q.room)) roomHits.push(r);
      }
    }
    const rank = (r) => (r.status.kind === 'free' ? r.status.free : -1);
    roomHits = roomHits.sort((a, z) => rank(z) - rank(a)).slice(0, 6);
  }
  const showBuildings = q.names.length > 0 || !q.room || state.picking;

  const html = [];
  if (state.picking) {
    if (state.origin?.source === 'picked') html.push('<button type="button" class="hit" data-act="here"><span class="n">Use my location</span></button>');
    if (state.pickPoint) html.push('<button type="button" class="hit" data-act="pin"><span class="n">Use the pin on the map</span></button>');
  }
  for (const r of roomHits) {
    const free = state.rankable && r.status.kind === 'free';
    html.push(`<button type="button" class="hit room ws" data-room="${esc(r.id)}">
      <span class="n rn">${roomNameHtml(r.id)}</span>
      <span class="s${free ? ' hot' : ''}">${state.rankable ? esc(roomPhrase(r.status)) : ''}</span>${stripHtml(state.rooms.rooms[r.id], schedDate(now))}</button>`);
  }
  if (showBuildings) {
    for (const p of ranked) {
      const name = segments(p.said, p.m.hl).map((s) => (s.on ? `<u>${esc(s.t)}</u>` : esc(s.t))).join('');
      html.push(`<button type="button" class="hit" data-code="${esc(p.code)}">
        <span class="n">${name}</span>${state.picking ? '' : `<span class="s${p.hot ? ' on' : ''}">${esc(p.sub)}</span>`}</button>`);
    }
  }
  if (q.any && !roomHits.length && !(showBuildings && ranked.length)) {
    html.push(`<p class="hit none"><span class="n">Nothing matches &ldquo;${esc(state.query.trim())}&rdquo;</span></p>`);
  }

  const box = $('hits');
  box.innerHTML = html.join('');
  for (const el of box.querySelectorAll('[data-room]')) el.onclick = () => openRoom(el.dataset.room);
  nowLine(box);
  for (const el of box.querySelectorAll('[data-code]')) {
    el.onclick = () => (state.picking ? pickBuilding(el.dataset.code) : openBuilding(el.dataset.code));
  }
  box.querySelector('[data-act="here"]')?.addEventListener('click', clearPickedOrigin);
  box.querySelector('[data-act="pin"]')?.addEventListener('click', pickMapPoint);
}

// ---------------------------------------------------------------- building

let libraryAvailability;
let libraryCheckedAt = 0;
let libraryRequest;

// The bookable group rooms in a library, checked live and at most once a minute.
function libraryRows(code) {
  if (clockIsPinned() || !['050', '005', '003'].includes(code)) return [];
  const now = clockNow();
  if (!libraryRequest && Date.now() - libraryCheckedAt >= 60_000) {
    libraryRequest = fetchLibraryRooms(now)
      .then((got) => {
        libraryAvailability = got;
      })
      .catch(() => {})
      .finally(() => {
        libraryCheckedAt = Date.now();
        libraryRequest = null;
        if (state.screen === 'building') paintBuilding();
      });
  }
  return rankLibraryRooms({
    availability: libraryAvailability, now, duration: '60',
    origin: state.origin, field: state.walkField, buildings: { [code]: state.buildings?.[code] },
  });
}

function paintBuilding() {
  const code = state.buildingCode;
  const now = clockNow();
  walkCache.clear();
  $('building-h').textContent = buildingName(code);
  const rooms = statuses(now).filter((r) => r.building === code);
  const order = (r) => (r.status.kind === 'free' ? 0 : r.status.kind === 'busy' ? 1 : 2);
  rooms.sort((a, z) => order(a) - order(z)
    || (a.status.kind === 'free' ? z.status.free - a.status.free : 0)
    || (a.status.kind === 'busy' ? a.status.at - z.status.at : 0)
    || String(a.n).localeCompare(String(z.n), undefined, { numeric: true }));

  const html = rooms.map((r) => {
    const free = state.rankable && r.status.kind === 'free';
    return `<button type="button" class="hit num ws${free ? '' : ' dim'}" data-room="${esc(r.id)}">
      <span class="n">${esc(r.n)}</span>${stripHtml(state.rooms.rooms[r.id], schedDate(now))}</button>`;
  });
  const study = state.study.find((s) => s.b === code && !state.counts?.[code]);
  if (study) {
    const door = doorAt(study, now);
    html.push(`<p class="hit"><span class="n">${door.when === 'open' ? 'Open' : 'Closed'}</span><span class="s">${door.when === 'open' ? esc(studyTill(door)) : door.when === 'before' ? `Opens ${timeOf(door.opensAt)}` : ''}</span></p>`);
  }
  for (const r of libraryRows(code)) {
    html.push(`<a class="hit" href="${LIBRARY_PORTAL}" target="_blank" rel="noopener">
      <span class="n">${esc(r.name)}</span><span class="s">Book ${libraryTime.format(r.start)} to ${libraryTime.format(r.end)}</span></a>`);
  }
  const box = $('b-rows');
  box.innerHTML = html.join('');
  for (const el of box.querySelectorAll('[data-room]')) el.onclick = () => openRoom(el.dataset.room);
  nowLine(box);
}

// ---------------------------------------------------------------- room

const dayShown = () => {
  const d = clockNow();
  d.setDate(d.getDate() + state.dayOffset);
  return d;
};

function paintRoom() {
  const id = state.roomId;
  const now = schedDate(clockNow());
  const shown = dayShown();
  const date = schedDate(shown);
  const iso = isoDate(date);
  const today = state.dayOffset === 0;
  const calendar = calendarOn(iso, state.classRooms, state.current);
  const schedule = today ? state.rooms : scheduleFor(date, !!calendar?.noClasses).index;
  const room = schedule.rooms[id];
  const hours = hoursFor(room.b, date.getDay());

  $('room-h').textContent = roomName(id);
  let head = '';
  let hot = false;
  if (!state.rankable) head = state.situation?.heading ?? '';
  else {
    const s = roomNow(blocksOn(state.rooms.rooms[id], now, state.rooms.sessions), hoursFor(room.b, now.getDay()), nowMinutes(now));
    head = roomPhrase(s);
    hot = s.kind === 'free';
  }
  $('room-s').textContent = head;
  $('room-s').classList.toggle('hot', hot);
  $('day-l').textContent = shown.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

  // A whole day the schedule cannot speak for is drawn shut.
  const claim = dayClaim({
    closed: hours === null,
    calendar,
    inTerm: inTermOn(iso, state.current, schedule),
    term: state.current?.termName,
  });
  const shut = today && !state.rankable
    ? state.situation?.heading ?? 'Closed'
    : calendar?.exams || calendar?.buildingsClosed || hours === null || claim.head.endsWith('does not cover this day')
      ? claim.head
      : null;
  const scroll = $('room-grid');
  scroll.innerHTML = dayGridHtml(room, date, schedule, { hours, nowMin: nowMinutes(now), isToday: today, closed: shut });
}

// The room the reader opened, kept so a wrong answer can be reported after the
// walk, when the app may have been killed.
function rememberPick(id) {
  const room = state.rooms?.rooms?.[id];
  if (!room) return;
  const now = schedDate(clockNow());
  const nowMin = nowMinutes(now);
  const busy = blocksOn(room, now, state.rooms.sessions);
  const s = roomNow(busy, hoursFor(room.b, now.getDay()), nowMin);
  const active = activeSessions(state.rooms.sessions, isoDate(now));
  const closer = s.kind === 'free' && s.byClass
    ? (room.busy ?? []).find((b) => Number(b[0]) === now.getDay() && Number(b[1]) === s.until && (!active || active[b[3]] !== false))
    : null;
  const { metres, walk } = walkTo(room.b);
  safeSet(KEY_PICK, JSON.stringify({
    id,
    type: room.type ?? null,
    cap: room.cap ?? null,
    building: room.b,
    metres: Number.isFinite(metres) ? Math.round(metres) : null,
    walk: Number.isFinite(walk) ? walk : null,
    gapStart: s.kind === 'free' ? nowMin : null,
    gapEnd: s.kind === 'free' ? s.until : null,
    session: closer ? closer[3] : s.kind === 'free' ? 'door' : null,
    usable: s.kind === 'free' ? s.usable : null,
    nowMin,
    busy,
    dayName: DAY_SHORT[now.getDay()],
    at: Date.now(),
  }));
}

// ---------------------------------------------------------------- diagnostics

async function cacheNames() {
  try {
    return await caches.keys();
  } catch {
    return [];
  }
}

async function paintAbout() {
  const names = await cacheNames();
  const shells = names.filter((n) => n.startsWith('vacant-shell-'));
  const build = shells.length === 1 ? shells[0].replace('vacant-shell-', '') : shells.length ? 'more than one' : 'unknown';
  const controlling = shells.length === 1 && Boolean(navigator.serviceWorker?.controller);

  let pick = null;
  try {
    pick = JSON.parse(safeGet(KEY_PICK) ?? 'null');
  } catch {
    pick = null;
  }

  const now = clockNow();
  const stale = staleness({ now, current: state.current });
  const block = diagnosticsBlock({
    build,
    controlling,
    routed: !!state.walkField,
    term: state.current?.term,
    termName: state.current?.termName,
    generated: state.current?.generated,
    ageDays: stale.days,
    stateKind: state.situation?.kind ?? '?',
    rooms: Object.keys(state.rooms?.rooms ?? {}).length,
    buildings: Object.keys(state.buildings ?? {}).length,
    sessions: (state.rooms?.sessions ?? []).length,
    originSource: state.origin?.source,
    accuracy: state.accuracy,
    originAgeS: state.origin?.at ? Math.round((Date.now() - state.origin.at) / 1000) : null,
    lat: state.origin?.lat,
    lon: state.origin?.lon,
    includeLocation: state.includeLocation,
    hoursSource: state.hoursSlug,
    hoursGenerated: state.hours?.generated,
    clock: `${isoDate(now)} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`,
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    caches: names,
    room: pick,
    busy: pick?.busy,
    dayName: pick?.dayName,
  });

  const issue =
    'https://github.com/EnesYilmazcode/Vacant/issues/new?template=wrong-answer.yml&labels=wrong-answer&diagnostics=' +
    encodeURIComponent(block);

  $('about-body').innerHTML = `
    <p class="prose">Everything here came out of memory and the cache. Nothing leaves the phone unless you tap a button.</p>
    <pre class="diag" id="diag">${esc(block)}</pre>
    <label class="optin"><input type="checkbox" id="loc-optin" ${state.includeLocation ? 'checked' : ''}>
      Include my coordinates, rounded to four decimals</label>
    <p class="acts">
      <button type="button" class="btn" id="copy">Copy</button>
      <a class="btn" id="report" href="${esc(issue)}" target="_blank" rel="noopener">This was wrong</a>
    </p>
    <p class="prose">A URL is not private, so your coordinates stay out of it until you tick the box.</p>
    <p class="prose">Class times come from Ohio State's public class search. Building hours come from the
      Registrar's classroom pool schedule. Building locations &copy; 2025 The Ohio State University,
      Facilities Information and Technology Services, GIS.
      <a href="${BASE}privacy.html">What this app does with your location</a></p>`;

  $('loc-optin').onchange = (e) => {
    state.includeLocation = e.target.checked;
    paintAbout();
  };
  $('copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(block);
      $('copy').textContent = 'Copied';
    } catch {
      // Some standalone iOS builds deny the clipboard; select the block instead.
      const pre = $('diag');
      const range = document.createRange();
      range.selectNodeContents(pre);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      $('copy').textContent = 'Select this text and copy';
    }
  };
}

// ---------------------------------------------------------------- origin

function useOrigin(origin, note) {
  state.origin = origin;
  state.accuracy = origin.accuracy;
  // One Dijkstra over the sidewalk graph per origin; every walk reads from it.
  state.walkField = Number.isFinite(origin?.lat) && Number.isFinite(origin?.lon)
    ? (state.router?.from(origin.lat, origin.lon, Infinity) ?? null)
    : null;
  walkCache.clear();
  frames.wake();
  state.originIsGuess = origin.source === 'oval';
  if (note) say(note);
}

function pickBuilding(code) {
  const b = state.buildings?.[code];
  if (!b) return;
  commitPickedOrigin({
    lat: b.lat,
    lon: b.lon,
    accuracy: PICKED_ACCURACY_M,
    source: 'picked',
    label: buildingName(code),
    at: Date.now(),
  });
}

function pickMapPoint() {
  if (!state.pickPoint) return;
  commitPickedOrigin({ ...state.pickPoint, accuracy: 0, source: 'picked', label: 'the pin', at: Date.now() });
}

function commitPickedOrigin(origin) {
  safeSet(KEY_ORIGIN, JSON.stringify(origin));
  // Now, not at the next fix: a deliberate choice is never overwritten by one.
  stopWatch();
  useOrigin(origin, null);
  state.pickPoint = null;
  say(`Measuring from ${origin.label}.`);
  history.back();
}

function clearPickedOrigin() {
  safeDel(KEY_ORIGIN);
  locate().then((got) => {
    useOrigin(got.origin, got.note);
    follow(got.origin);
    if (state.screen === 'search') history.back();
    else refresh();
  });
}

// ---------------------------------------------------------------- screens

const SCREENS = ['home', 'search', 'building', 'room', 'about'];

function show(name) {
  closeMenu();
  for (const id of SCREENS) $(id).hidden = id !== name;
  state.screen = name;
  // On a phone every page covers the map; on a desktop it sits beside it.
  document.body.classList.toggle('nomap', name !== 'home' && !desktop());
  document.body.dataset.screen = name;
  frames.wake();
}

function showHome() {
  show('home');
  state.picking = false;
  state.pickPoint = null;
  if (state.ready) paintHome();
}

function showSearch(view = {}) {
  state.picking = view.v === 'pick';
  state.query = view.q ?? '';
  show('search');
  $('find-q').value = state.query;
  $('find-q').placeholder = state.picking ? 'Starting building' : 'Search buildings';
  $('find-q').setAttribute('aria-label', state.picking ? 'Pick the building to measure walks from' : 'Search buildings and rooms');
  loadShorts();
  if (state.ready) paintSearch();
  $('hits').scrollTop = 0;
}

function showBuilding(code) {
  state.buildingCode = code;
  show('building');
  paintBuilding();
  target({ id: code, building: code });
  $('b-rows').scrollTop = 0;
  focusHeading($('building-h'));
}

function showRoom(id, { keepDay = false } = {}) {
  const room = state.classRooms?.rooms?.[id];
  if (!room) return showHome();
  if (!keepDay) state.dayOffset = 0;
  state.roomId = id;
  show('room');
  paintRoom();
  target({ id, building: room.b });
  $('room-grid').scrollTop = 0;
  focusHeading($('room-h'));
}

function showAbout() {
  show('about');
  paintAbout();
  focusHeading($('about-h'));
}

function route(entry) {
  const v = entry?.v;
  if (v === 'room') showRoom(entry.room);
  else if (v === 'building') showBuilding(entry.code);
  else if (v === 'search' || v === 'pick') showSearch(entry);
  else if (v === 'about') showAbout();
  else showHome();
}

const cleanUrl = () => location.pathname + location.hash;

function openSearch() {
  history.pushState({ v: 'search', q: '' }, '', cleanUrl());
  showSearch({ v: 'search' });
  $('find-q').focus({ preventScroll: true });
}

function openPick() {
  history.pushState({ v: 'pick', q: '' }, '', cleanUrl());
  showSearch({ v: 'pick' });
  $('find-q').focus({ preventScroll: true });
}

function openBuilding(code) {
  history.pushState({ v: 'building', code }, '', cleanUrl());
  showBuilding(code);
}

function openRoom(id) {
  rememberPick(id);
  history.pushState({ v: 'room', room: id }, '', `?room=${encodeURIComponent(id)}`);
  showRoom(id);
}

function openAbout() {
  history.pushState({ v: 'about' }, '', cleanUrl());
  showAbout();
}

// A shared room link opens on the room with home one Back below it.
function openWantedRoom() {
  if (!state.ready || state.screen !== 'home') return false;
  const wanted = new URLSearchParams(location.search).get('room');
  if (!wanted || !state.classRooms?.rooms?.[wanted]) return false;
  history.replaceState({ v: 'home' }, '', cleanUrl());
  openRoom(wanted);
  return true;
}

// Recompute. Never on a timer: a list that re-sorts under a thumb loses the row
// somebody was reaching for. It runs on coming back to the foreground, on a
// moved fix while home is idle, and when asked.
function refresh() {
  if (!state.classRooms || !state.roomEvents) return;
  const now = schedDate(clockNow());
  state.situation = resolveState({ now, current: state.current, index: state.classRooms });
  const overlaid = scheduleFor(now, !!state.situation?.classesSuspended);
  state.rooms = overlaid.index;
  state.situation = resolveState({ now, current: state.current, index: state.rooms });
  state.rankable = state.situation.ranked;
  if (state.screen === 'home') paintHome();
  else if (state.screen === 'search') paintSearch();
  else if (state.screen === 'building') paintBuilding();
  else if (state.screen === 'room') {
    const at = $('room-grid').scrollTop;
    paintRoom();
    $('room-grid').scrollTop = at;
  }
}

// ---------------------------------------------------------------- the menu

let closeMenu = () => {};

function attachMenu() {
  const btn = $('menu');
  const pop = $('menu-pop');
  const showPop = (on) => {
    pop.hidden = !on;
    btn.setAttribute('aria-expanded', String(on));
    for (const id of SCREENS) $(id).inert = on && id !== 'home';
    if (on) pop.querySelector('.m-item').focus({ preventScroll: true });
    else btn.focus({ preventScroll: true });
  };
  closeMenu = () => {
    if (pop.hidden) return;
    pop.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
    for (const id of SCREENS) $(id).inert = false;
  };
  btn.onclick = () => showPop(pop.hidden);
  // Pointerdown, so a press on the backdrop never also lands on a row under it.
  pop.addEventListener('pointerdown', (e) => {
    if (e.target !== pop) return;
    e.preventDefault();
    showPop(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || pop.hidden) return;
    e.preventDefault();
    showPop(false);
  });
  const act = (id, go) => {
    $(id).onclick = () => {
      closeMenu();
      go();
    };
  };
  act('m-pick', openPick);
  act('m-recheck', () => refresh());
  act('m-about', openAbout);
}

// ---------------------------------------------------------------- the watch
//
// locate() answers once; this keeps the answer true while the student walks.
// followAction() in js/state.js decides who may re-order: a fix landing under a
// finger, or anywhere but an idle home panel, moves the dot and nothing else.
//
// The last position acted on, deliberately not state.origin: off campus that
// is the Oval, and measuring the next fix against it would accept every one.
let lastFix = null;
let lastFixAt = 0;
let lastFixAccuracy = null;

const watch = createWatch({
  geolocation: () => navigator.geolocation,
  visible: () => typeof document === 'undefined' || document.visibilityState !== 'hidden',
  onFix,
  onError: onWatchError,
  options: {
    // High accuracy, like the boot fix. Without it phones answer from wifi and
    // cell towers, often hundreds of metres off indoors, which moves every walk
    // figure on screen. The watch only runs while the page is visible.
    enableHighAccuracy: true,
    // Zero, where the boot fix takes one up to a minute old. A minute of
    // walking is 78 m at WALK_MPM, nearly twice FOLLOW_M, so a cached fix here
    // is exactly the staleness this watch exists to remove.
    maximumAge: 0,
  },
});

function startWatch() {
  watch.start(state.origin);
}

// A watch behind a locked screen asks where the phone is for a panel nobody can
// see. The page comes back through refresh().
function stopWatch() {
  watch.stop();
}

function onWatchError(err) {
  // A denied permission is terminal on iOS, so the watch is closed.
  if (err?.code === 1) stopWatch();
}

function onFix(p) {
  const act = followAction({
    screen: state.screen,
    // Home lights the best room on its own; that is not a choice to hold.
    selected: state.screen === 'home' ? null : state.selected,
    dragging: state.dragging,
    picked: state.origin?.source === 'picked',
    scrolled: SCREENS.some((id) => !$(id).hidden && ($(id).querySelector('.scroll')?.scrollTop ?? 0) > 0),
  });
  if (act === 'stop') return stopWatch();

  const here = { lon: p.coords.longitude, lat: p.coords.latitude };
  const at = Date.now();
  // A wifi guess arriving between GPS readings must not throw away a tight fix.
  if (looseFix({
    accuracy: p.coords.accuracy,
    current: lastFix ? lastFixAccuracy : null,
    ageMs: at - lastFixAt,
  })) return;
  const moved = followFix({
    movedM: lastFix ? distanceMetres(lastFix, here) : Infinity,
    sinceMs: lastFix ? at - lastFixAt : Infinity,
  });
  if (!moved) return;
  lastFix = here;
  lastFixAt = at;
  lastFixAccuracy = p.coords.accuracy;

  const far = offCampus(here);
  useOrigin(
    far ? ovalOrigin() : { ...here, accuracy: p.coords.accuracy, source: 'gps', label: null, at },
    far ? NO_WALK_OVAL : null,
  );
  if (act === 'rank') refresh();
}

// Started once the boot fix has landed, never beside it.
function follow(origin) {
  if (origin?.source === 'gps') {
    lastFix = { lat: origin.lat, lon: origin.lon };
    lastFixAt = origin.at ?? Date.now();
    lastFixAccuracy = origin.accuracy;
  }
  startWatch();
}

// ---------------------------------------------------------------- boot

async function boot() {
  // One deadline covers the whole path to a first answer, so a stalled network
  // rejects into the same catch a 503 does. The position carries its own.
  const signal = AbortSignal.timeout(NETWORK_TIMEOUT_MS);
  const json = (f) => fetchJson(`${BASE}data/${f}`, signal);

  flyoverStart = performance.now();
  frames.wake();

  // Geolocation starts immediately and runs beside the fetches.
  const fix = locate();

  // The map is a layer, not the app: a broken campus.json costs the map only.
  json('campus.json')
    .then((campus) => {
      state.campus = campus;
      const shorter = Math.min(window.innerWidth, window.innerHeight) || 390;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      state.basemap = buildBasemap(campus, pixelsPerGridFor(campus, shorter, dpr));
      watchScheme((palette) => {
        state.basemap = buildBasemap(campus, pixelsPerGridFor(campus, shorter, dpr), palette);
        frames.wake();
      });
      // The first frame with anything to draw on it. render() paints nothing and
      // asks for nothing while state.basemap is null, so without this the map
      // stays black until the next tap.
      frames.wake();
      if (state.settled) {
        settle();
        if (state.selected) frame(state.selected.building);
      }
    })
    .catch(() => {
      $('map').hidden = true;
      state.mapless = true;
      if (state.ready && state.screen === 'home') paintHome();
      console.warn('Vacant: no basemap. The panel still answers.');
    });

  const current = await json('current.json');
  state.current = current;

  const [rooms, roomEvents, termBuildings, hours, walkGraph, study, located] = await Promise.all([
    parsedIndex(`${BASE}${current.rooms}`, signal),
    fetchJson(`${BASE}${current.events}`, signal),
    fetchJson(`${BASE}${current.buildings}`, signal).then((d) => d.buildings),
    json('buildings-hours.json').catch(() => null),
    // Awaited, so the walk model cannot flip under a reader.
    json('walk-graph.json').catch(() => null),
    // The libraries and the Union; their doors go into the router too.
    json('study-spaces.json').catch(() => null),
    fix,
  ]);
  const buildings = { ...(study?.buildings ?? {}), ...termBuildings };
  state.study = Array.isArray(study?.spaces) ? study.spaces : [];
  state.classRooms = rooms;
  state.roomEvents = roomEvents;
  state.buildings = buildings;
  state.router = createRouter(decodeWalkGraph(walkGraph), buildings);
  state.counts = roomsPerBuilding(rooms);
  state.hours = hours;
  const [slug, table] = pickHoursTerm(hours, current);
  state.hoursSlug = slug;
  state.hoursTerm = table;
  useOrigin(located.origin, located.note);
  follow(located.origin);

  state.ready = true;
  $('home').classList.add('ready');
  performance.mark('vacant:ready');
  refresh();
  // A reload lands back on the page its history entry names.
  if (history.state?.v && history.state.v !== 'home' && state.screen === 'home') route(history.state);
  else openWantedRoom();
}

// Nothing came back, or what came back was not a schedule.
function bootFailed() {
  // js/firstrun.js owns the refusal when nothing is cached.
  if ($('cold')) return;
  $('rows').innerHTML = `<p class="row best none"><span class="n">Could not load the schedule</span></p>
    <button type="button" class="row alt" id="retry"><span class="n">Try again</span></button>`;
  // A reload, not a second boot(): boot() starts a render loop and a position request.
  $('retry').onclick = () => location.reload();
  $('home').classList.add('failed');
  measurePanel();
}

window.addEventListener('DOMContentLoaded', () => {
  if (!history.state) history.replaceState({ v: 'home' }, '', location.pathname + location.search + location.hash);
  $('q-open').onclick = openSearch;
  for (const el of document.querySelectorAll('[data-back]')) el.onclick = () => history.back();
  $('find').onsubmit = (e) => {
    e.preventDefault();
    $('hits').querySelector('button')?.click();
  };
  $('find-q').oninput = (e) => {
    state.query = e.target.value;
    history.replaceState({ ...history.state, q: state.query }, '', cleanUrl());
    paintSearch();
    $('hits').scrollTop = 0;
  };
  $('day-prev').onclick = () => {
    state.dayOffset -= 1;
    showRoom(state.roomId, { keepDay: true });
  };
  $('day-next').onclick = () => {
    state.dayOffset += 1;
    showRoom(state.roomId, { keepDay: true });
  };

  window.addEventListener('popstate', (e) => route(e.state));

  // Coming back to the foreground is when the answer is certainly stale.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return stopWatch();
    startWatch();
    refresh();
  });

  // The finger flag: a fix that lands mid-touch may move the dot, not the rows.
  window.addEventListener('pointerdown', () => {
    state.dragging = true;
  });
  for (const type of ['pointerup', 'pointercancel']) {
    window.addEventListener(type, () => {
      state.dragging = false;
    });
  }

  attachMenu();
  window.addEventListener('resize', () => {
    remPx = 0;
    document.body.classList.toggle('nomap', state.screen !== 'home' && !desktop());
    measurePanel();
    nowLines();
    frames.wake();
  });

  // js/install.js writes --bar-h on the body when its rail comes and goes, the
  // one layout change no event announces.
  new MutationObserver(() => {
    measurePanel();
    frames.wake();
  }).observe(document.body, { attributes: true, attributeFilter: ['style'] });

  // Drag to pan, wheel or pinch to zoom. Once a finger has moved the camera the
  // app stops reframing, otherwise every repaint would undo it.
  attachGestures($('map'), {
    onPan: (dx, dy) => {
      if (!state.basemap || !state.view) return;
      state.view = panBy(state.view, dx, dy, state.basemap, viewport());
      state.userMoved = true;
      frames.wake();
    },
    onZoom: (factor, anchor) => {
      if (!state.basemap || !state.view) return;
      state.view = zoomBy(state.view, factor, state.basemap, viewport(), anchor);
      state.userMoved = true;
      frames.wake();
    },
    onTap: (point) => {
      if (!state.picking || !state.basemap || !state.view || !state.campus) return;
      const [lon, lat] = toLonLat(unproject(point, state.basemap, state.view, viewport()), state.campus);
      state.pickPoint = { lat, lon };
      paintSearch();
      frames.wake();
      say('Pin placed on the map.');
    },
  });

  armDev();

  boot().catch(bootFailed);
});

// ------------------------------------------------------------- the dev seam
//
// Three exports, imported by js/dev.js and nothing else. devApply moves the
// same clock and origin the app reads, then calls the same refresh().

export { state as devState };

export function devApply({ at, origin, note } = {}) {
  if (at !== undefined) pinClock(at);
  if (origin !== undefined) useOrigin(origin, note ?? null);
  if (!state.ready) return;
  refresh();
  openWantedRoom();
}

// What the app currently believes, for the panel's readout. A copy.
export function devReadout() {
  return {
    ready: state.ready,
    screen: state.screen,
    when: clockNow().toString(),
    simulated: clockIsPinned(),
    rankable: state.rankable,
    refused: state.situation?.refused ?? null,
    heading: state.situation?.heading ?? null,
    origin: state.origin ? { ...state.origin } : null,
    top: state.best.map((r) => ({ id: r.id, name: roomName(r.id), walk: r.walk, usable: r.status.usable })),
  };
}

// --------------------------------------------------------------- arming dev
//
// js/dev.js is loaded on demand and is not in the shell, so a student who never
// asks for it never downloads it. Ask with ?dev=1, #dev, or D three times.
const DEV_KEY = 'vacant.dev';

// A scene also stands you somewhere, on a day, at a minute: ?dev1.
const SCENE = /^dev\d+$/;

function devScene(url, hash) {
  for (const key of url.keys()) if (SCENE.test(key)) return key;
  const value = url.get('dev');
  if (value && SCENE.test(value)) return value;
  const name = hash.replace(/^#/, '');
  return SCENE.test(name) ? name : null;
}

function openDev(scene) {
  if (document.getElementById('dev')) return;
  import('./dev.js')
    .then((m) => m.start(scene))
    .catch(() => {
      /* a dev panel that will not load is not worth breaking the app over */
    });
}

function armDev() {
  let armed = false;
  let scene = null;
  try {
    const url = new URLSearchParams(location.search);
    scene = devScene(url, location.hash);
    if (url.get('dev') === '1' || location.hash === '#dev' || scene) {
      sessionStorage.setItem(DEV_KEY, '1');
    }
    armed = sessionStorage.getItem(DEV_KEY) === '1';
  } catch {
    /* private mode with storage off is simply not in dev mode */
  }
  if (armed) {
    state.dev = true;
    openDev(scene);
  }

  let hits = [];
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'd' && e.key !== 'D') return;
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
    const t = Date.now();
    hits = hits.filter((h) => t - h < 2000);
    hits.push(t);
    if (hits.length < 3) return;
    hits = [];
    try {
      sessionStorage.setItem(DEV_KEY, '1');
    } catch {
      /* still opens, just does not survive a reload */
    }
    state.dev = true;
    openDev();
  });
}
