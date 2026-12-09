// The camera, offline. Every function under test is pure arithmetic over plain
// objects, so none of this needs a browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ARROW_MIN_PX,
  ARROW_PX,
  ARROW_SPREAD,
  FIT_PAD,
  MAX_MAGNIFICATION,
  PAN_MARGIN,
  SETTLED_SPAN,
  SPAN_MAX,
  SPAN_MIN,
  clampView,
  createFrameLoop,
  drawTarget,
  drawYou,
  fitPair,
  footprintFor,
  makeView,
  metresPerScreenPx,
  panBy,
  project,
  spanLimits,
  unproject,
  zoomBy,
  LIGHT_PALETTE,
  buildingHeightM,
  campusBlocks,
  drawGlow,
  extrude,
  frontWalls,
  glowSet,
  mixColor,
  outerRing,
  paintOrder,
  ringArea,
} from '../../js/map.js';
import { bandFor, sideFor } from '../../js/sheet.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

// The shipped basemap, pinned to what buildBasemap actually produces for
// data/campus.json on a dpr-2 phone: a 2693x2229 raster at 0.99 m per pixel.
// Literals rather than a rebuild, because buildBasemap needs a canvas and
// because a fixture that re-derives the implementation's own formula would pass
// for a wrong one.
const BASEMAP = {
  sx: 0.04109250105127766,
  sy: 0.03399711528193119,
  width: 2693,
  height: 2229,
  size: 2229,
  metresPerPx: 0.993897140735481,
};

// A 390x844 phone. `band` is the map above the sheet: 523 px at the peek
// detent, 186 px at full.
const PEEK = { width: 390, height: 844, band: 523, dpr: 2 };
const FULL = { width: 390, height: 844, band: 186, dpr: 2 };
const LEGACY = { width: 390, height: 844, dpr: 2 };
// A wider, denser screen, where the magnification cap binds before SPAN_MIN.
const WIDE = { width: 430, height: 932, band: 560, dpr: 3 };

const CENTRE = makeView({ cx: 33000, cy: 33000, span: SETTLED_SPAN, rotation: 0 });
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) < tol, `${what}: ${a} vs ${b}`);

// --- the band, which is what hid the dot ---

test('the map centres in the band, not in the CSS box', () => {
  // The dot sat 101 px BELOW the top of the sheet on this phone, drawn
  // correctly and then covered, and 0 of 40 you-to-room lines were drawn in
  // full. The view centre must now land above the sheet.
  const at = project([CENTRE.cx, CENTRE.cy], BASEMAP, CENTRE, PEEK);
  assert.deepEqual(at, [195, 261.5]);
  assert.ok(at[1] < PEEK.band, 'the centre of the view is behind the sheet');
});

test('a viewport with no band behaves exactly as it did before', () => {
  const withBand = { ...LEGACY, band: LEGACY.height };
  assert.deepEqual(
    project([40000, 30000], BASEMAP, CENTRE, LEGACY),
    project([40000, 30000], BASEMAP, CENTRE, withBand),
  );
});

test('project and unproject are inverses, rotation included', () => {
  for (const view of [CENTRE, makeView({ ...CENTRE, rotation: 0.37 })]) {
    for (const g of [[33000, 33000], [41234, 28765], [10, 65000]]) {
      const back = unproject(project(g, BASEMAP, view, PEEK), BASEMAP, view, PEEK);
      near(back[0], g[0], 1e-6, 'gx');
      near(back[1], g[1], 1e-6, 'gy');
    }
  }
});

test('metres per screen pixel is the ground the band is showing', () => {
  const m = metresPerScreenPx(BASEMAP, CENTRE, PEEK);
  near(m, 1.5905, 0.001, 'metres per px');
  // 523 px of band at the settled span is about 830 m of campus, which is the
  // measured figure the peek detent was chosen on.
  near(m * PEEK.band, 832, 3, 'ground across the band');
});

// --- limits ---

test('zoom stops before the raster turns to mush', () => {
  const { min, max } = spanLimits(BASEMAP, WIDE);
  assert.equal(max, SPAN_MAX);
  assert.ok(min > SPAN_MIN, `min ${min} should be held above ${SPAN_MIN}`);
  const scale = Math.min(WIDE.width, WIDE.band) / (min * BASEMAP.size);
  near(scale * WIDE.dpr, MAX_MAGNIFICATION, 1e-9, 'magnification at the tightest span');
});

test('on a 390 px phone SPAN_MIN is the binding limit, at both detents', () => {
  // The scale axis is the shorter of the width and the band, so on this phone
  // the 390 px width decides at both detents and 0.12 is reached first. Span
  // 0.12 blits at 2.92x here, inside the cap.
  assert.equal(spanLimits(BASEMAP, PEEK).min, SPAN_MIN);
  assert.equal(spanLimits(BASEMAP, FULL).min, SPAN_MIN);
  const scale = Math.min(PEEK.width, PEEK.band) / (SPAN_MIN * BASEMAP.size);
  near(scale * PEEK.dpr, 2.92, 0.01, 'magnification at SPAN_MIN');
});

test('an impossible viewport collapses to a single span rather than inverting', () => {
  const huge = { width: 4000, height: 4000, band: 4000, dpr: 3 };
  const { min, max } = spanLimits(BASEMAP, huge);
  assert.equal(min, max);
  assert.equal(max, SPAN_MAX);
});

// --- clamping ---

test('clampView holds the span inside the limits and never mutates', () => {
  const tight = makeView({ cx: 33000, cy: 33000, span: 0.01, rotation: 0.2 });
  const out = clampView(tight, BASEMAP, PEEK);
  assert.equal(tight.span, 0.01, 'the input view was mutated');
  assert.equal(out.span, spanLimits(BASEMAP, PEEK).min);
  assert.equal(out.rotation, 0.2, 'rotation passes through');
  assert.equal(clampView(makeView({ ...CENTRE, span: 9 }), BASEMAP, PEEK).span, SPAN_MAX);
});

test('edge buildings can move clear of the sheet without losing the map', () => {
  const gridW = BASEMAP.width / BASEMAP.sx;
  const gridH = BASEMAP.height / BASEMAP.sy;
  const west = clampView(makeView({ cx: -1e6, cy: gridH / 2, span: 0.2 }), BASEMAP, PEEK);
  const east = clampView(makeView({ cx: 1e6, cy: gridH / 2, span: 0.2 }), BASEMAP, PEEK);
  const south = clampView(makeView({ cx: gridW / 2, cy: -1e6, span: 0.2 }), BASEMAP, PEEK);
  const north = clampView(makeView({ cx: gridW / 2, cy: 1e6, span: 0.2 }), BASEMAP, PEEK);

  near(project([0, gridH / 2], BASEMAP, west, PEEK)[0], PEEK.width * PAN_MARGIN, 1e-6, 'west edge');
  near(project([gridW, gridH / 2], BASEMAP, east, PEEK)[0], PEEK.width * (1 - PAN_MARGIN), 1e-6, 'east edge');
  near(project([gridW / 2, 0], BASEMAP, south, PEEK)[1], PEEK.band * (1 - PAN_MARGIN), 1e-6, 'south edge');
  near(project([gridW / 2, gridH], BASEMAP, north, PEEK)[1], PEEK.band * PAN_MARGIN, 1e-6, 'north edge');
});

// A 1440x900 laptop on the desktop split: the list panel docked on the right.
const DESK = {
  width: 1440,
  height: 900,
  band: bandFor('list', 900, 0, true),
  right: sideFor('list', 1440, 16, true),
  dpr: 2,
};

test('on a desktop the map centres in the strip left of the side panel', () => {
  const pane = DESK.width - DESK.right;
  const at = project([CENTRE.cx, CENTRE.cy], BASEMAP, CENTRE, DESK);
  near(at[0], pane / 2, 1e-6, 'centre x');
  near(at[1], DESK.height / 2, 1e-6, 'centre y, the panel covers none of the height');
  const back = unproject(at, BASEMAP, CENTRE, DESK);
  near(back[0], CENTRE.cx, 1e-6, 'round trip x');
  near(back[1], CENTRE.cy, 1e-6, 'round trip y');
});

test('the east of campus can be pulled out from under the side panel', () => {
  // Composed for the whole width, the east edge stopped at 70% of 1440px,
  // which is 1008px and under a panel starting at 904px.
  const gridW = BASEMAP.width / BASEMAP.sx;
  const gridH = BASEMAP.height / BASEMAP.sy;
  const pane = DESK.width - DESK.right;
  const east = clampView(makeView({ cx: 1e6, cy: gridH / 2, span: 0.2 }), BASEMAP, DESK);
  const x = project([gridW, gridH / 2], BASEMAP, east, DESK)[0];
  near(x, pane * (1 - PAN_MARGIN), 1e-6, 'east edge');
  assert.ok(x < pane, `the east edge reaches ${x}px, the panel starts at ${pane}px`);
});

test('the side panel is only there on the desktop split, and never on ask', () => {
  assert.equal(sideFor('list', 1440, 16, false), 0);
  assert.equal(sideFor('ask', 1440, 16, true), 0);
  // right: 1.5rem; width: min(32rem, 40vw), from index.html.
  assert.equal(sideFor('list', 1440, 16, true), 512 + 24);
  assert.equal(sideFor('room', 1000, 16, true), 400 + 24);
  assert.match(read('index.html'), /right: 1\.5rem; top: 1\.5rem; bottom: 1\.5rem;\s*width: min\(32rem, 40vw\)/);
  assert.equal(bandFor('room', 900, 0, true), 900);
  assert.equal(bandFor('room', 900, 60, true), 840);
});

test('an axis wider than the map centres on it instead of pinning to an edge', () => {
  // A wide screen over a thin band: the view holds more east to west than
  // campus has, so x has to centre. Pinning it to an edge instead slides the
  // map to one side and leaves it there.
  const letterbox = { width: 2000, height: 400, band: 100, dpr: 1 };
  const out = clampView(makeView({ cx: 0, cy: 0, span: SPAN_MAX }), BASEMAP, letterbox);
  const gridW = BASEMAP.width / BASEMAP.sx;
  near(out.cx, gridW / 2, 1, 'cx centred');
  assert.ok(out.cy > 0, 'cy clamped rather than left at the corner');
});

// --- pan ---

test('the map goes with the finger', () => {
  const g = [40000, 30000];
  const before = project(g, BASEMAP, CENTRE, PEEK);
  const after = project(g, BASEMAP, panBy(CENTRE, 60, -25, BASEMAP, PEEK), PEEK);
  near(after[0] - before[0], 60, 1e-6, 'the ground followed x');
  near(after[1] - before[1], -25, 1e-6, 'the ground followed y');
});

test('dragging right lowers cx, and panning does not mutate', () => {
  const out = panBy(CENTRE, 80, 0, BASEMAP, PEEK);
  assert.ok(out.cx < CENTRE.cx, `cx went ${CENTRE.cx} to ${out.cx}`);
  assert.equal(CENTRE.cx, 33000);
  assert.equal(out.span, CENTRE.span);
});

test('pan is rotation aware', () => {
  // Turned a quarter turn, a sideways drag has to move the camera along the
  // other grid axis. During the flyover the view is rotated by up to 3 degrees,
  // so a naive pan would drift.
  const turned = makeView({ cx: 33000, cy: 33000, span: SETTLED_SPAN, rotation: Math.PI / 2 });
  const out = panBy(turned, 100, 0, BASEMAP, PEEK);
  near(out.cx, turned.cx, 1e-6, 'cx unchanged by a sideways drag at 90 degrees');
  assert.notEqual(out.cy, turned.cy, 'cy carried the drag instead');
  const g = [40000, 30000];
  const moved =
    project(g, BASEMAP, out, PEEK)[0] - project(g, BASEMAP, turned, PEEK)[0];
  near(moved, 100, 1e-6, 'the ground still followed the finger');
});

test('a fling stops at the bounded pan margin', () => {
  const out = panBy(CENTRE, 1e6, 1e6, BASEMAP, PEEK);
  const gridH = BASEMAP.height / BASEMAP.sy;
  near(project([0, out.cy], BASEMAP, out, PEEK)[0], PEEK.width * PAN_MARGIN, 1e-6, 'left stop');
  near(project([out.cx, gridH], BASEMAP, out, PEEK)[1], PEEK.band * PAN_MARGIN, 1e-6, 'top stop');
});

// --- zoom ---

test('zooming in divides the span, zooming out multiplies it', () => {
  assert.equal(zoomBy(CENTRE, 2, BASEMAP, PEEK).span, SETTLED_SPAN / 2);
  assert.equal(zoomBy(CENTRE, 0.5, BASEMAP, PEEK).span, SETTLED_SPAN * 2 <= SPAN_MAX ? SETTLED_SPAN * 2 : SPAN_MAX);
  assert.equal(CENTRE.span, SETTLED_SPAN, 'the input view was mutated');
});

test('an anchored zoom keeps the ground under the finger', () => {
  const anchor = [120, 90];
  const ground = unproject(anchor, BASEMAP, CENTRE, PEEK);
  for (const factor of [1.4, 0.7, 2.5]) {
    const out = zoomBy(CENTRE, factor, BASEMAP, PEEK, anchor);
    const back = project(ground, BASEMAP, out, PEEK);
    near(back[0], anchor[0], 1e-6, `x at factor ${factor}`);
    near(back[1], anchor[1], 1e-6, `y at factor ${factor}`);
  }
});

test('an anchored zoom is anchor aware when the view is rotated', () => {
  const turned = makeView({ cx: 33000, cy: 33000, span: SETTLED_SPAN, rotation: 0.5 });
  const anchor = [300, 60];
  const ground = unproject(anchor, BASEMAP, turned, PEEK);
  const back = project(ground, BASEMAP, zoomBy(turned, 1.6, BASEMAP, PEEK, anchor), PEEK);
  near(back[0], anchor[0], 1e-6, 'x');
  near(back[1], anchor[1], 1e-6, 'y');
});

test('zoom respects the same limits as everything else', () => {
  const { min, max } = spanLimits(BASEMAP, PEEK);
  assert.equal(zoomBy(CENTRE, 1000, BASEMAP, PEEK, [10, 10]).span, min);
  assert.equal(zoomBy(CENTRE, 0.001, BASEMAP, PEEK, [10, 10]).span, max);
});

test('a zoom with no anchor holds the centre still', () => {
  const out = zoomBy(CENTRE, 1.5, BASEMAP, PEEK);
  assert.equal(out.cx, CENTRE.cx);
  assert.equal(out.cy, CENTRE.cy);
});

// --- fit, which is issue #51 ---

test('fitPair puts you and the room on screen with padding', () => {
  const you = [40000, 30000];
  const room = [49000, 36000];
  const view = fitPair(you, room, BASEMAP, PEEK);
  near(view.cx, 44500, 1e-9, 'centred between the two');
  near(view.cy, 33000, 1e-9, 'centred between the two');

  const a = project(you, BASEMAP, view, PEEK);
  const b = project(room, BASEMAP, view, PEEK);
  for (const p of [a, b]) {
    assert.ok(p[0] > 0 && p[0] < PEEK.width, `x off screen at ${p[0]}`);
    assert.ok(p[1] > 0 && p[1] < PEEK.band, `y behind the sheet at ${p[1]}`);
  }
  // The binding axis here is x, so the pair should sit just inside the pad.
  const margin = Math.min(a[0], b[0]);
  near(margin, FIT_PAD * PEEK.width, 1, 'padding on the binding axis');
});

test('fitPair frames a pair that a fixed span would put off screen', () => {
  // At the shipped fixed 0.28 the far half of the list drew its target outside
  // the band. The fit has to widen for those.
  const you = [30000, 30000];
  const room = [52000, 48000];
  const view = fitPair(you, room, BASEMAP, PEEK);
  assert.ok(view.span > SETTLED_SPAN, `span ${view.span} did not widen`);
  const b = project(room, BASEMAP, view, PEEK);
  assert.ok(b[0] > 0 && b[0] < PEEK.width && b[1] > 0 && b[1] < PEEK.band, `target at ${b}`);
});

test('fitPair on two points in the same building falls back to the tightest span', () => {
  const p = [44000, 33000];
  assert.equal(fitPair(p, p, BASEMAP, PEEK).span, spanLimits(BASEMAP, PEEK).min);
});

test('fitPair with no separation on one axis lets the other decide', () => {
  const view = fitPair([40000, 33000], [49000, 33000], BASEMAP, PEEK);
  assert.ok(Number.isFinite(view.span), `span was ${view.span}`);
  const b = project([49000, 33000], BASEMAP, view, PEEK);
  near(b[0], (1 - FIT_PAD) * PEEK.width, 1, 'padded on the axis that binds');
});

test('fitPair clamps rather than zooming past the ends of the range', () => {
  const far = fitPair([0, 0], [65000, 65000], BASEMAP, PEEK);
  assert.equal(far.span, SPAN_MAX);
  const same = fitPair([44000, 33000], [44010, 33010], BASEMAP, PEEK);
  assert.ok(same.span >= spanLimits(BASEMAP, PEEK).min);
});

test('fitPair does not mutate its inputs', () => {
  const you = [40000, 30000];
  const room = [49000, 36000];
  fitPair(you, room, BASEMAP, PEEK);
  assert.deepEqual(you, [40000, 30000]);
  assert.deepEqual(room, [49000, 36000]);
});

// --- footprints, the render half of issue #50 ---

// Two unit squares, delta encoded, one at 100,100 and one 40 grid steps east.
const CAMPUS = {
  grid: 1000,
  bbox: [-83.04, 39.98, -83.0, 40.02],
  layers: {
    building: [
      [[100, 100, 10, 0, 0, 10, -10, 0]],
      [[140, 100, 10, 0, 0, 10, -10, 0]],
    ],
  },
};

test('a keyed map lights the building the key names, not the nearest centroid', () => {
  const keyed = { ...CAMPUS, buildingCode: ['003', '210'] };
  // This point is closest to the FIRST square, so a centroid search would pick
  // it. 21 of 86 real buildings are decided by a margin under 30 m against a
  // median footprint about 41 m across, which is what that search gets wrong.
  const rings = footprintFor(keyed, '210', [106, 105]);
  assert.deepEqual(rings[0][0], [140, 100], 'the key lost to the guess');
});

test('an unkeyed map still finds a footprint by centroid', () => {
  const rings = footprintFor({ ...CAMPUS }, '210', [106, 105]);
  assert.deepEqual(rings[0][0], [100, 100]);
});

test('a key that is not on the map falls back rather than giving up', () => {
  const keyed = { ...CAMPUS, buildingCode: ['003', '210'] };
  assert.deepEqual(footprintFor(keyed, '999', [144, 105])[0][0], [140, 100]);
});

test('nothing within range gives nothing to light', () => {
  assert.equal(footprintFor({ ...CAMPUS }, '', [900, 900]), null);
  assert.equal(footprintFor({ ...CAMPUS }, '', null), null);
  assert.equal(footprintFor({ grid: 1000, layers: { building: [] } }, '003', [1, 1]), null);
});

test('the decoded index is memoised out of sight of JSON', () => {
  const keyed = { ...CAMPUS, buildingCode: ['003', '210'] };
  footprintFor(keyed, '003', null);
  assert.deepEqual(Object.keys(keyed), ['grid', 'bbox', 'layers', 'buildingCode']);
  assert.equal(footprintFor(keyed, '003', null)[0][0][0], 100, 'second call still answers');
});

// --- drawing, against a recording context ---

function stubCtx() {
  const calls = [];
  const rec = (name) => (...args) => calls.push([name, ...args]);
  return {
    calls,
    save: rec('save'),
    restore: rec('restore'),
    setTransform: rec('setTransform'),
    translate: rec('translate'),
    rotate: rec('rotate'),
    scale: rec('scale'),
    fillRect: rec('fillRect'),
    drawImage: rec('drawImage'),
    beginPath: rec('beginPath'),
    closePath: rec('closePath'),
    moveTo: rec('moveTo'),
    lineTo: rec('lineTo'),
    arc: rec('arc'),
    fill: rec('fill'),
    stroke: rec('stroke'),
    setLineDash: rec('setLineDash'),
    roundRect: rec('roundRect'),
    fillText: rec('fillText'),
    measureText: (t) => ({ width: t.length * 7 }),
  };
}

const arcs = (ctx) => ctx.calls.filter((c) => c[0] === 'arc');

test('the dot is drawn in the band, at a size that cannot go sub-pixel', () => {
  const ctx = stubCtx();
  drawYou(ctx, { at: [33000, 33000], accuracyM: 0 }, BASEMAP, CENTRE, PEEK);
  const [, x, y, r] = arcs(ctx)[0];
  assert.deepEqual([x, y], [195, 261.5]);
  assert.ok(r >= 6, `dot radius ${r}`);
});

test('accuracy arrives in metres and is converted here', () => {
  // app.js used to rebuild this out of basemap.sy and the view scale by hand,
  // which is the only reason it knew about either.
  const ctx = stubCtx();
  drawYou(ctx, { at: [33000, 33000], accuracyM: 100 }, BASEMAP, CENTRE, PEEK);
  const ring = arcs(ctx)[0];
  near(ring[3], 100 / metresPerScreenPx(BASEMAP, CENTRE, PEEK), 1e-9, 'accuracy ring');
  assert.equal(arcs(ctx).length, 2, 'ring and dot');
});

test('an accuracy ring smaller than the dot is not drawn', () => {
  const ctx = stubCtx();
  drawYou(ctx, { at: [33000, 33000], accuracyM: 5 }, BASEMAP, CENTRE, PEEK);
  assert.equal(arcs(ctx).length, 1, 'only the dot');
});

test('no fix at all draws nothing and does not throw', () => {
  const ctx = stubCtx();
  drawYou(ctx, { at: null, accuracyM: 40 }, BASEMAP, CENTRE, PEEK);
  assert.equal(ctx.calls.length, 0);
});

test('the target takes the footprint it is given', () => {
  const ctx = stubCtx();
  const footprint = [[[33000, 33000], [33100, 33000], [33100, 33100]]];
  drawTarget(ctx, { footprint, from: null, to: null }, BASEMAP, CENTRE, PEEK);
  assert.equal(ctx.calls.filter((c) => c[0] === 'lineTo').length, 2);
  assert.equal(ctx.calls.filter((c) => c[0] === 'fill').length, 1);
});

test('the map draws no text, on any length of line', () => {
  // The pill used to be drawn at the midpoint of any line long enough to hold
  // it, and this second pair is that case: it drew "1 min walk" before #75.
  // The minutes come out of walkMinutes, which multiplies the straight-line
  // metres by DETOUR = 1.3, so the pill answered for a path 30% longer than the
  // dashed line it was sitting on. The row already says the same number without
  // a drawing beside it to disagree with.
  for (const [from, to] of [
    [[33000, 33000], [33500, 33000]],
    [[30000, 30000], [40000, 40000]],
  ]) {
    const ctx = stubCtx();
    drawTarget(ctx, { footprint: null, from, to, label: '1 min walk' }, BASEMAP, CENTRE, PEEK);
    const drawn = ctx.calls.map((c) => c[0]);
    assert.ok(!drawn.includes('fillText'), `text drawn for ${from} to ${to}`);
    assert.ok(!drawn.includes('measureText'), 'a label was still measured');
    assert.ok(!drawn.includes('roundRect'), 'the pill behind the label is still drawn');
    assert.ok(drawn.includes('stroke'), 'the line itself still has to be drawn');
  }
});

test('neither the map nor its caller has a text-drawing seam left', () => {
  // A `label` option nobody passes is a pill waiting to come back. Both halves
  // of it are gone: the drawing in js/map.js and the string js/app.js fed it.
  assert.ok(!/fillText|measureText/.test(read('js/map.js')), 'js/map.js draws text again');
  // The row strip still says "N min walk", which is the whole point: the number
  // belongs where nothing is drawn beside it to contradict it. What must not
  // come back is a label handed to the map.
  const call = read('js/app.js').match(/drawTarget\(\s*ctx,\s*\{[^}]*\}/);
  assert.ok(call, 'the drawTarget call in js/app.js moved; this test needs to follow it');
  assert.ok(!/label/.test(call[0]), `js/app.js passes a label again: ${call[0]}`);
});

// --- the head on the walk line ---

// The last path drawn, as points. The head is the only three-point path
// drawTarget emits, so reading back from the final beginPath is enough to find
// it without the test knowing the order of everything before it.
const lastPath = (ctx) => {
  const start = ctx.calls.map((c) => c[0]).lastIndexOf('beginPath');
  return ctx.calls
    .slice(start)
    .filter((c) => c[0] === 'moveTo' || c[0] === 'lineTo')
    .map((c) => [c[1], c[2]]);
};

const walk = (from, to, viewport = PEEK) => {
  const ctx = stubCtx();
  drawTarget(ctx, { footprint: null, from, to }, BASEMAP, CENTRE, viewport);
  return ctx;
};

test('the walk line carries a head, and it is on the destination end', () => {
  // Which end of the line is the answer. Without a head the line is symmetrical
  // and the only thing naming the destination is the lit footprint, which a
  // fitted view can push under the sheet or off the side of the band.
  const from = [33000, 33000];
  const to = [34560, 33000];
  const head = lastPath(walk(from, to));
  assert.equal(head.length, 3, `the head is ${head.length} points`);

  const b = project(to, BASEMAP, CENTRE, PEEK);
  const a = project(from, BASEMAP, CENTRE, PEEK);
  near(head[1][0], b[0], 1e-9, 'the point of the head is the destination');
  near(head[1][1], b[1], 1e-9, 'the point of the head is the destination');

  for (const wing of [head[0], head[2]]) {
    near(Math.hypot(wing[0] - b[0], wing[1] - b[1]), ARROW_PX, 1e-9, 'wing length');
    // Behind the point, which is what makes it an arrow rather than a cross:
    // each wing is nearer the origin than the destination is.
    assert.ok(
      Math.hypot(wing[0] - a[0], wing[1] - a[1]) < Math.hypot(b[0] - a[0], b[1] - a[1]),
      `a wing at ${wing} is past the destination`,
    );
  }
  // Symmetric about the shaft, at the spread the module names.
  const half = Math.hypot(head[0][0] - head[2][0], head[0][1] - head[2][1]) / 2;
  near(half, ARROW_PX * Math.sin(ARROW_SPREAD), 1e-9, 'half the head width');
});

test('the head is solid where the shaft is dashed', () => {
  // The dashes say this is a bearing and not a route through doors. The head
  // says which end of it to walk to, and a dashed head is a dotted smudge at
  // 11px.
  const ctx = walk([33000, 33000], [34560, 33000]);
  const start = ctx.calls.map((c) => c[0]).lastIndexOf('beginPath');
  const dashes = ctx.calls.slice(0, start).filter((c) => c[0] === 'setLineDash');
  assert.deepEqual(dashes.at(-1)[1], [], 'the head is drawn with the shaft dash still set');
});

test('a head is the same size at any zoom, like the dashes it ends', () => {
  // Screen pixels, not metres. The fit widens span from 0.113 to 0.431 across
  // the ranked rows, and a head measured on the ground would be four times the
  // size at one end of that than at the other.
  // Far enough apart to clear ARROW_MIN_PX at the widest span the fit can
  // reach: the pair the other tests use is 40.1 px at settled and 24.9 at
  // SPAN_MAX, which is the short line the test below is about.
  const from = [33000, 33000];
  const to = [37000, 33000];
  const wide = makeView({ ...CENTRE, span: SPAN_MAX });
  const ctx = stubCtx();
  drawTarget(ctx, { footprint: null, from, to }, BASEMAP, wide, PEEK);
  const head = lastPath(ctx);
  const b = project(to, BASEMAP, wide, PEEK);
  near(Math.hypot(head[0][0] - b[0], head[0][1] - b[1]), ARROW_PX, 1e-9, 'wing length, zoomed out');
});

test('a line too short to hold a head does not get one', () => {
  // Standing at the building. The head would be as long as the line and would
  // draw as a scribble over the footprint, and a line with no head still says
  // the building is right there.
  const from = [33000, 33000];
  const short = [33000 + 20 * (BASEMAP.metresPerPx / 6), 33000];
  const ctx = walk(from, short);
  const a = project(from, BASEMAP, CENTRE, PEEK);
  const b = project(short, BASEMAP, CENTRE, PEEK);
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  assert.ok(len < ARROW_MIN_PX, `the fixture line is ${len.toFixed(1)} px, not short`);
  assert.equal(lastPath(ctx).length, 2, 'a head was drawn on a line that cannot hold one');
});

test('the dashes stay readable on a line the fit has zoomed right in on', () => {
  const ctx = stubCtx();
  drawTarget(
    ctx,
    { footprint: null, from: [33000, 33000], to: [34560, 33000], label: null },
    BASEMAP,
    CENTRE,
    PEEK,
  );
  const dash = ctx.calls.find((c) => c[0] === 'setLineDash' && c[1].length === 2)[1];
  const a = project([33000, 33000], BASEMAP, CENTRE, PEEK);
  const b = project([34560, 33000], BASEMAP, CENTRE, PEEK);
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  assert.ok(dash[0] * 2 < len, `a ${len.toFixed(1)} px line cannot hold a ${dash[0]} px dash pair`);
});

// --- the frame loop, which used to have no way of stopping

// requestAnimationFrame, on a clock this test owns: queue() holds the pending
// callbacks and pump() runs the ones queued so far, so "how many frames did
// this cost" is a count rather than a guess.
function fakeFrames() {
  const queue = [];
  let stamp = 0;
  return {
    request: (cb) => queue.push(cb),
    get queued() {
      return queue.length;
    },
    // One display frame at 60 Hz. Callbacks queued BY these callbacks wait for
    // the next pump, the way the browser holds them for the next frame.
    pump() {
      const due = queue.splice(0, queue.length);
      stamp += 16.7;
      for (const cb of due) cb(stamp);
      return due.length;
    },
  };
}

test('a settled screen costs one frame and then nothing', () => {
  // The defect in #75, reduced: nothing is moving, so draw says it wants no
  // more frames. Before the fix this counted 290 callbacks in 2 seconds; the
  // ceiling here is 1, and the loop pumped 120 times cannot exceed it.
  const clock = fakeFrames();
  let painted = 0;
  const settled = createFrameLoop(clock.request, () => {
    painted += 1;
    return false;
  });

  settled.wake();
  assert.equal(settled.pending, true, 'the wake has to buy a frame');
  clock.pump();
  assert.equal(painted, 1);
  assert.equal(settled.pending, false, 'the loop is still holding a frame open');

  // Two seconds of display frames with nobody waking it.
  for (let i = 0; i < 120; i++) clock.pump();
  assert.equal(painted, 1, `an idle screen painted ${painted} times`);
  assert.equal(clock.queued, 0, 'a frame is still queued on an idle screen');
});

test('a draw that says it is still moving keeps the loop running', () => {
  // The flyover. It is the loading state, so it has to run to the end of itself
  // without anything poking it.
  const clock = fakeFrames();
  let painted = 0;
  const flyover = createFrameLoop(clock.request, () => {
    painted += 1;
    return painted < 30;
  });
  flyover.wake();
  for (let i = 0; i < 60; i++) clock.pump();
  assert.equal(painted, 30, 'the drift stopped early or never stopped');
  assert.equal(flyover.pending, false);
});

test('the loop restarts when whatever settled it starts again', () => {
  // Back to the question restarts the flyover, a tap moves the camera, a fix
  // moves the dot. Every one of those is a wake on a loop that had stopped, and
  // a loop that cannot be restarted is a map that freezes.
  const clock = fakeFrames();
  let moving = false;
  let painted = 0;
  const loop = createFrameLoop(clock.request, () => {
    painted += 1;
    return moving;
  });

  loop.wake();
  clock.pump();
  assert.equal(painted, 1);

  moving = true;
  loop.wake();
  for (let i = 0; i < 5; i++) clock.pump();
  assert.equal(painted, 6, 'the restarted loop did not keep going');

  moving = false;
  clock.pump();
  assert.equal(painted, 7);
  for (let i = 0; i < 10; i++) clock.pump();
  assert.equal(painted, 7, 'it never came back to rest');
});

test('waking a loop that is already awake does not stack frames', () => {
  // A drag delivers pointermove faster than the display draws, and every one of
  // them wakes the loop. Three moves inside one frame must buy one frame.
  const clock = fakeFrames();
  let painted = 0;
  const loop = createFrameLoop(clock.request, () => {
    painted += 1;
    return false;
  });
  loop.wake();
  loop.wake();
  loop.wake();
  assert.equal(clock.queued, 1, `${clock.queued} frames queued for three wakes`);
  clock.pump();
  assert.equal(painted, 1);
});

test('a wake raised from inside the draw is not swallowed', () => {
  // A fix landing on the same tick the frame is painting. The flag is cleared
  // before the draw for exactly this: cleared after, the wake would find it set
  // and the frame it asked for would never be requested.
  const clock = fakeFrames();
  let painted = 0;
  let loop;
  loop = createFrameLoop(clock.request, () => {
    painted += 1;
    if (painted === 1) loop.wake();
    return false;
  });
  loop.wake();
  clock.pump();
  assert.equal(clock.queued, 1, 'the wake from inside the draw was lost');
  clock.pump();
  assert.equal(painted, 2);
});

test('nothing in js/app.js asks for a frame outside the loop', () => {
  // render() used to open with `raf = requestAnimationFrame(render)`, which is
  // what made it unstoppable. The one remaining call is the request handed to
  // createFrameLoop; anything else is a second loop nobody can stop.
  const app = read('js/app.js');
  const asks = app.match(/requestAnimationFrame/g) ?? [];
  assert.equal(asks.length, 1, `js/app.js requests frames in ${asks.length} places`);
  assert.match(app, /createFrameLoop\(\(cb\) => requestAnimationFrame\(cb\), render\)/);
});

// ---- the band each screen leaves

// One 393x852 phone on two screens. `band` is the strip above the sheet, and it
// is read out of js/sheet.js rather than typed here, so moving where a screen
// rests moves this fixture with it.
const ROOM_BAND = { width: 393, height: 852, band: bandFor('room', 852), dpr: 3 };
const LIST_BAND = { width: 393, height: 852, band: bandFor('list', 852), dpr: 3 };
// The sheet's top edge is where the band ends.
const ROOM_SHEET_TOP = ROOM_BAND.band;

// You and the room you are being sent to, projected the way render() draws
// them: fitted through one viewport and then read back through the same one.
const inkSpan = (viewport) => {
  const you = [33000, 31000];
  const room = [35400, 37000];
  const view = fitPair(you, room, BASEMAP, viewport);
  const a = project(you, BASEMAP, view, viewport)[1];
  const b = project(room, BASEMAP, view, viewport)[1];
  return { top: Math.min(a, b), bottom: Math.max(a, b) };
};

test('the room screen frames the walk line in the strip the room screen leaves', () => {
  // Why this test exists: composed for the list's band and then drawn under a
  // 613px sheet, 164 of the 206px of REAL target ink came out under the panel at
  // 393x852, measured off the canvas, which is 79.6%. The 0.62 below is a
  // different number about a different thing: it is this synthetic pair's own
  // fraction, 204.0px of it spanning y 162.0 to 366.0 under LIST_BAND.
  assert.equal(ROOM_BAND.band, 239, 'the room screen no longer opens at 0.72');
  assert.equal(LIST_BAND.band, 528, 'the ranked list no longer rests at peek');

  const wrong = inkSpan(LIST_BAND);
  const under = (wrong.bottom - Math.max(wrong.top, ROOM_SHEET_TOP)) / (wrong.bottom - wrong.top);
  near(under, 0.62, 0.01, 'the list band hides the line the room screen is about');

  const right = inkSpan(ROOM_BAND);
  assert.ok(
    right.bottom < ROOM_SHEET_TOP,
    `the line ends at ${right.bottom}, under a sheet whose top is ${ROOM_SHEET_TOP}`,
  );
});

test('a room sheet dragged back down leaves the target framed high, not centred', () => {
  // The accepted cost of keying the band to the screen's RESTING height. Pull
  // the room sheet down to peek and 528px of map is uncovered, but the camera is
  // still composed for the 239 the screen rests at. The alternative is a band
  // that tracks the live drag, which zoomed the map out and slid it upward under
  // the thumb every time the sheet moved.
  const ink = inkSpan(ROOM_BAND);
  const mid = (ink.top + ink.bottom) / 2;
  near(mid, ROOM_BAND.band / 2, 1, 'the pair is centred in the band it was fitted for');
  assert.ok(mid < LIST_BAND.band / 2, `${mid} is not high in the 528 px peek uncovers`);
});

// --- buildings as blocks

test('a building is drawn from its largest ring, not its courtyard', () => {
  const outer = [[0, 0], [100, 0], [100, 100], [0, 100]];
  const court = [[40, 40], [40, 60], [60, 60], [60, 40]];
  assert.equal(outerRing([court, outer]), outer);
  assert.equal(ringArea(outer), 10000);
  assert.equal(ringArea(court), -400, 'a hole winds the other way');
});

test('only the walls facing the viewer are drawn, shaded by which way they face', () => {
  // A diamond seen from the south: its two lower edges face the viewer, one
  // to the west and one to the east. Both winding orders give the same walls.
  const ccw = [[50, 0], [100, 50], [50, 100], [0, 50]];
  for (const ring of [ccw, [...ccw].reverse()]) {
    const walls = frontWalls(ring, 10);
    assert.equal(walls.length, 2);
    assert.deepEqual(walls.map((w) => w.side).sort(), ['left', 'right']);
    for (const w of walls) {
      assert.ok(Math.min(w.pts[0][1], w.pts[1][1]) === 0, 'a back wall was drawn');
      assert.deepEqual(w.pts[2], [w.pts[1][0], w.pts[1][1] + 10], 'the wall rises by the lift');
    }
  }
  // A square: only its south edge. East and west edges run straight away from
  // the viewer and have no face to show.
  const square = frontWalls([[0, 0], [100, 0], [100, 100], [0, 100]], 10);
  assert.equal(square.length, 1);
  assert.deepEqual(square[0].pts.slice(0, 2), [[0, 0], [100, 0]]);
});

test('the roof is the footprint lifted north, and the box covers it', () => {
  const block = extrude([[0, 0], [100, 0], [100, 50], [0, 50]], 20);
  assert.deepEqual(block.roof[2], [100, 70]);
  assert.deepEqual(block.box, [0, 0, 100, 70]);
  assert.equal(block.minY, 0);
});

test('heights are guessed from footprint area, classrooms taller and both capped', () => {
  assert.equal(buildingHeightM(1600, true), 20);
  assert.equal(buildingHeightM(1600, false), 6 + 40 / 6);
  assert.equal(buildingHeightM(1e7, true), 34);
  assert.equal(buildingHeightM(1e7, false), 26);
  assert.ok(buildingHeightM(400, true) > buildingHeightM(400, false));
});

test('blocks paint back to front, the southmost base last', () => {
  const order = paintOrder([{ minY: 10 }, { minY: 300 }, { minY: 50 }]).map((b) => b.minY);
  assert.deepEqual(order, [300, 50, 10]);
});

test('a lit block repaints with whatever stands in front of it, and nothing behind', () => {
  const blocks = [
    { code: 'behind', box: [0, 100, 50, 200] },
    { code: 'lit', box: [0, 50, 50, 120] },
    { code: 'front', box: [10, 0, 40, 60] },
    { code: 'elsewhere', box: [500, 0, 600, 40] },
  ];
  assert.deepEqual(glowSet(blocks, (b) => b.code === 'lit'), [1, 2]);
  assert.deepEqual(glowSet(blocks, () => false), []);
});

test('the shipped campus becomes one block per building, in paint order', () => {
  const campus = JSON.parse(read('data/campus.json'));
  const blocks = campusBlocks(campus);
  assert.equal(blocks.length, campus.layers.building.length);
  for (let i = 1; i < blocks.length; i++) assert.ok(blocks[i - 1].minY >= blocks[i].minY);
  assert.ok(blocks.every((b) => b.walls.length > 0 && b.heightM >= 6 && b.heightM <= 34));
  assert.equal(blocks.filter((b) => b.code).length, campus.buildingCode.filter(Boolean).length);
  assert.deepEqual(Object.keys(campus), Object.keys(JSON.parse(read('data/campus.json'))));
});

test('glow mixes toward red by intensity', () => {
  assert.equal(mixColor('#000000', '#ff4d3d', 0), 'rgb(0, 0, 0)');
  assert.equal(mixColor('#000000', '#ff4d3d', 1), 'rgb(255, 77, 61)');
  assert.equal(mixColor('#000000', '#ff4d3d', 2), 'rgb(255, 77, 61)', 'clamped');
});

test('drawGlow draws the chosen building and says so', () => {
  const campus = JSON.parse(read('data/campus.json'));
  const blocks = campusBlocks(campus);
  const code = blocks.find((b) => b.code).code;
  const basemap = { ...BASEMAP, blocks, palette: LIGHT_PALETTE, edgeWidth: 1 };
  const ctx = { ...stubCtx(), transform: () => {} };
  assert.equal(drawGlow(ctx, { chosen: code }, basemap, CENTRE, PEEK), true);
  assert.ok(ctx.calls.some((c) => c[0] === 'fill'));
  const none = { ...stubCtx(), transform: () => {} };
  assert.equal(drawGlow(none, { chosen: 'no such code' }, basemap, CENTRE, PEEK), false);
  assert.equal(none.calls.length, 0, 'nothing lit, nothing drawn');
});
