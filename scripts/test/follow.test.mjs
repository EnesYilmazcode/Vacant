// The location watch, and the four things it is not allowed to do.
//
// Offline, no DOM, no phone. The decisions are pure and live in js/state.js for
// that reason; the wiring that consults them is read out of js/app.js as text,
// the way every other app.js behaviour in this suite is, because that file
// reaches for `document` at import time and cannot be imported here.
//
// Why this file is as long as it is. Issue #87 is a change to what the app does
// while nobody is holding a phone in front of it, and the one measurement that
// would settle it — battery over a fifteen minute walk — has not been taken.
// These tests are the only evidence there is, so each gate gets one that fails
// if the gate is deleted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { WALK_MPM } from '../../js/engine.js';
import {
  FOLLOW_M, FOLLOW_MS, LOOSE_HOLD_MS, LOOSE_M, createWatch, followAction, followFix, looseFix,
} from '../../js/state.js';
import { OVAL, offCampus } from '../../js/location.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const APP = readFileSync(join(ROOT, 'js', 'app.js'), 'utf8').replace(/\r\n/g, '\n');
const LOCATION = readFileSync(join(ROOT, 'js', 'location.js'), 'utf8').replace(/\r\n/g, '\n');
const STATE = readFileSync(join(ROOT, 'js', 'state.js'), 'utf8').replace(/\r\n/g, '\n');

// A phone on the list screen with nothing under a thumb. Every gate test below
// starts from this and turns exactly one thing on, so a test that goes green
// for the wrong reason has nowhere to hide.
const idle = { screen: 'list', selected: null, dragging: false, picked: false, scrolled: false };

// ------------------------------------------------------------- the thresholds


test('the time floor is longer than a fix and shorter than the distance takes to cover', () => {
  // A watch on a phone delivers about one position a second. The floor exists
  // so a stationary phone whose readings wander cannot re-rank on every one of
  // them, and it must stay well under the 31 seconds a walking student needs to
  // cover FOLLOW_M, or it would be the binding gate instead of the distance.
  const secondsToCover = (FOLLOW_M / WALK_MPM) * 60;
  assert.ok(FOLLOW_MS >= 1000, 'the floor is shorter than the gap between fixes');
  assert.ok(FOLLOW_MS / 1000 < secondsToCover, 'the clock, not the distance, decides when to re-rank');
});

// ----------------------------------------------------------------- followFix

test('a fix that has not moved far enough does nothing', () => {
  assert.equal(followFix({ movedM: FOLLOW_M - 1, sinceMs: 60000 }), false);
  assert.equal(followFix({ movedM: 0, sinceMs: 60000 }), false);
  assert.equal(followFix({ movedM: FOLLOW_M, sinceMs: 60000 }), true);
  assert.equal(followFix({ movedM: 400, sinceMs: 60000 }), true);
});

test('a fix that arrives too soon does nothing however far it moved', () => {
  assert.equal(followFix({ movedM: 5000, sinceMs: FOLLOW_MS - 1 }), false);
  assert.equal(followFix({ movedM: 5000, sinceMs: FOLLOW_MS }), true);
});

test('the first fix of a session passes both gates', () => {
  // js/app.js has no previous position to measure against and hands in Infinity
  // for both, which is the only way a walk can start being followed at all.
  assert.equal(followFix({ movedM: Infinity, sinceMs: Infinity }), true);
});

test('a malformed fix fails closed rather than reading as movement', () => {
  // `movedM < minM` would have let every one of these through as "moved far
  // enough", which is a re-rank on a position that does not exist.
  assert.equal(followFix({ movedM: NaN, sinceMs: 60000 }), false);
  assert.equal(followFix({ movedM: undefined, sinceMs: 60000 }), false);
  assert.equal(followFix({ movedM: 5000, sinceMs: NaN }), false);
  assert.equal(followFix({}), false);
});

// --------------------------------------------------------------- the gates
//
// One test per line of the issue's list. Delete the branch each names from
// followAction and its test is the one that goes red.



test('a selected row holds the order', () => {
  assert.equal(followAction({ ...idle, selected: { id: 'RM0001' } }), 'hold');
  // Zero and the empty string are not selections, but they are falsy, and a
  // `selected` test written as a truth test would re-rank under a row id of 0.
  assert.equal(followAction({ ...idle, selected: 0 }), 'hold');
  assert.equal(followAction({ ...idle, selected: '' }), 'hold');
});

test('a finger on the sheet holds the order, wherever it is', () => {
  // This is the sentence refresh() is written around: a list that re-sorts
  // under a thumb loses the row somebody was reaching for.
  assert.equal(followAction({ ...idle, dragging: true }), 'hold');
  assert.equal(followAction({ ...idle, screen: 'near', dragging: true }), 'hold');
  // Including on the room screen, where the repaint it would otherwise get
  // rewrites the markup under the finger that is dragging the sheet.
  assert.equal(followAction({ ...idle, screen: 'room', dragging: true }), 'hold');
});

test('a scrolled list is a touched list', () => {
  // "Re-rank freely when the list is idle and untouched." Rows under the fold
  // are rows somebody scrolled to see, and answer() paints from the top, so a
  // re-rank here takes both the order and their place in it.
  assert.equal(followAction({ ...idle, scrolled: true }), 'hold');
  assert.equal(followAction({ ...idle, screen: 'near', scrolled: true }), 'hold');
});

test('a picked origin stops the watch instead of being overwritten', () => {
  // A deliberate choice is not a sensor reading. This is the first test in the
  // function, so it holds on every screen and under every other condition.
  assert.equal(followAction({ ...idle, picked: true }), 'stop');
  assert.equal(followAction({ ...idle, screen: 'room', picked: true }), 'stop');
  assert.equal(followAction({ ...idle, dragging: true, picked: true }), 'stop');
  for (const screen of ['ask', 'list', 'near', 'room', 'pick', 'about']) {
    assert.equal(followAction({ ...idle, screen, picked: true }), 'stop');
  }
});

test('the picker and the about pane hold, because the list is not what is on screen', () => {
  assert.equal(followAction({ ...idle, screen: 'pick' }), 'hold');
  assert.equal(followAction({ ...idle, screen: 'about' }), 'hold');
  // answer() reframes the map camera on the new origin and repaints a list
  // nobody can see. Neither is worth doing while somebody types a building name.
  assert.notEqual(followAction({ ...idle, screen: 'pick' }), 'rank');
});

// ------------------------------------------------------- the wiring, as text

test('the watch exists at all', () => {
  // `grep -rn "watchPosition" js/` returned nothing when #87 was filed, which is
  // the whole bug: one fix at boot, and every walk figure for the rest of the
  // session measured from a place the student had already left.
  // The calls moved into createWatch when the handle was extracted, so what
  // app.js has to show now is that it injects the real geolocation object.
  assert.match(APP, /createWatch\(\{/, 'nothing opens a watch any more');
  assert.match(APP, /geolocation: \(\) => navigator\.geolocation/, 'the watch is wired to something other than the phone');
  assert.match(STATE, /watchPosition\(onFix, onError, options\)/);
  assert.match(STATE, /clearWatch\(id\)/, 'clearWatch is not being handed the handle it opened');
});

test('the watch asks for high accuracy and refuses a cached fix', () => {
  // The options are the config createWatch is built with now, not a literal
  // inside startWatch. Read them there; the behavioural test further down
  // proves they reach watchPosition.
  const start = APP.slice(APP.indexOf('const watch = createWatch({'), APP.indexOf('function startWatch()'));
  assert.ok(start.length > 0, 'the watch config moved');
  // Without high accuracy phones answer from wifi and cell towers, often
  // hundreds of metres off indoors, and every walk minute moves with them.
  assert.match(start, /enableHighAccuracy: true/);
  assert.doesNotMatch(start, /enableHighAccuracy: false/);
  // maximumAge 0 on the watch, because a minute-old position is precisely the
  // staleness being removed: 78 m of walking at WALK_MPM, nearly two FOLLOW_M.
  assert.match(start, /maximumAge: 0/);
  // The boot fix samples a high accuracy watch with no cache, and keeps a
  // coarse one-shot that may use a 60 s cached position as its fallback.
  const boot = LOCATION.slice(LOCATION.indexOf('export function locate('));
  assert.match(boot, /enableHighAccuracy: true, timeout: FIX_TIMEOUT_MS, maximumAge: 0/);
  assert.match(boot, /enableHighAccuracy: false, timeout: FIX_TIMEOUT_MS, maximumAge: 60000/);
});


test('a much looser fix is dropped before the throttle sees it', () => {
  const fix = APP.slice(APP.indexOf('function onFix(p)'), APP.indexOf('function follow(origin)'));
  // Dropped before it can move the origin or reset the throttle, so it is asked
  // before followFix and before lastFix is written.
  assert.match(fix, /if \(looseFix\(\{\s*accuracy: p\.coords\.accuracy,\s*current: lastFix \? lastFixAccuracy : null,\s*ageMs: at - lastFixAt,\s*\}\)\) return;/);
  assert.ok(fix.indexOf('looseFix(') < fix.indexOf('followFix('), 'the accuracy gate runs after the throttle');
  assert.match(fix, /lastFixAccuracy = p\.coords\.accuracy;/);
  assert.match(APP, /lastFixAccuracy = origin\.accuracy;/, 'the boot fix accuracy is not what the first watch fix is judged against');
});

test('a much looser reading cannot replace a tight one while it is fresh', () => {
  // A 20 m GPS origin, then a 300 m wifi guess five seconds later.
  assert.equal(looseFix({ accuracy: 300, current: 20, ageMs: 5000 }), true);
  // Twice as loose but inside 50 m is ordinary GPS jitter and passes.
  assert.equal(looseFix({ accuracy: 45, current: 10, ageMs: 5000 }), false);
  assert.equal(looseFix({ accuracy: LOOSE_M, current: 10, ageMs: 5000 }), false);
  assert.equal(looseFix({ accuracy: LOOSE_M + 1, current: 10, ageMs: 5000 }), true);
  // Past 50 m but no more than twice the current one passes too.
  assert.equal(looseFix({ accuracy: 160, current: 80, ageMs: 5000 }), false);
  assert.equal(looseFix({ accuracy: 161, current: 80, ageMs: 5000 }), true);
});

test('a loose reading wins once the tight one is old, and with nothing to compare', () => {
  assert.equal(looseFix({ accuracy: 300, current: 20, ageMs: LOOSE_HOLD_MS - 1 }), true);
  assert.equal(looseFix({ accuracy: 300, current: 20, ageMs: LOOSE_HOLD_MS }), false);
  // The Oval or a first fix has no accuracy to hold the line with.
  assert.equal(looseFix({ accuracy: 300, current: null, ageMs: 0 }), false);
  assert.equal(looseFix({ accuracy: 300, current: undefined, ageMs: 0 }), false);
  // A reading with no accuracy at all is not trusted over a known tight one.
  assert.equal(looseFix({ accuracy: undefined, current: 20, ageMs: 0 }), true);
  assert.equal(looseFix({ accuracy: NaN, current: 20, ageMs: 0 }), true);
  // The hold has to outlast the throttle, or followFix would make it dead code.
  assert.ok(LOOSE_HOLD_MS > FOLLOW_MS);
});

test('the off-campus circle runs on every accepted position, not only the first', () => {
  // #87 names this: a student who walks out of OFF_CAMPUS_KM with the app open
  // used to keep a ranking measured from the last point inside it, and never
  // saw the note. One function, called from both paths.
  assert.match(LOCATION, /export const offCampus = \(here\) =>/);
  const boot = LOCATION.slice(LOCATION.indexOf('export function locate('));
  assert.match(boot, /if \(offCampus\(here\)\) return finish\(oval, NO_WALK_OVAL\);/);
  const fix = APP.slice(APP.indexOf('function onFix(p)'), APP.indexOf('function follow(origin)'));
  assert.match(fix, /const far = offCampus\(here\);/);
  assert.match(fix, /far \? ovalOrigin\(\) :/);
  assert.match(fix, /far \? NO_WALK_OVAL : null/);
});

test('the circle it draws is the one the constant is documented against', () => {
  assert.equal(offCampus(OVAL), false, 'the Oval itself is off campus');
  // A tenth of a degree of latitude is 11.1 km, which is Cleveland by the
  // standards of this circle. The 2.2 km constant is measured in js/app.js
  // against Animal Science at 1.410 km, so a point inside that stays inside.
  assert.equal(offCampus({ lat: OVAL.lat + 0.1, lon: OVAL.lon }), true);
  assert.equal(offCampus({ lat: OVAL.lat + 0.01, lon: OVAL.lon }), false, '1.11 km out is off campus');
});

test('the watch starts after the first fix and stops with the page', () => {
  // Started AFTER the boot fix rather than beside it: two position callbacks
  // racing to be the first origin is two answers to the question the app opens
  // with.
  const boot = APP.slice(APP.indexOf('async function boot()'));
  assert.match(boot, /useOrigin\(located\.origin, located\.note\);\n  follow\(located\.origin\);/);

  const hook = APP.slice(APP.indexOf("addEventListener('visibilitychange'"));
  const body = hook.slice(0, hook.indexOf('});'));
  // A background watch is a battery complaint, and nothing on a hidden page can
  // be re-ranked anyway.
  assert.match(body, /if \(document\.visibilityState !== 'visible'\) return stopWatch\(\);/);
  assert.match(body, /startWatch\(\);/);
  assert.ok(body.indexOf('stopWatch()') < body.indexOf('startWatch()'), 'the hidden branch stopped guarding');
});

test('a picked origin is never followed and never overwritten', () => {
  // Not merely ignored on arrival: the watch is never opened, so a student who
  // picked a building pays no battery for a position nothing will read. The
  // refusal is createWatch's now, and the behavioural test above runs it.
  assert.match(STATE, /if \(origin\.source === 'picked'\) return 'picked';/);
  // And a pick made MID-SESSION closes a watch that is already open, rather
  // than waiting for a position to arrive and be judged -- which, with
  // maximumAge 0 and no timeout, may be minutes away or never.
  const pick = APP.slice(APP.indexOf('function pickBuilding(code)'), APP.indexOf('function pickBuilding(code)') + 1400);
  assert.match(pick, /stopWatch\(\);\n  useOrigin\(origin, null\);/, 'a mid-session pick leaves the watch running');
  // pickedOrigin() still short-circuits before geolocation is asked at all,
  // which is the same rule one layer up.
  const locate = LOCATION.slice(LOCATION.indexOf('export function locate('));
  assert.match(locate, /picked = pickedOrigin\(\)/);
  assert.match(locate, /if \(picked\) return Promise\.resolve/);
});

test('a denied permission closes the watch rather than leaving it open', () => {
  const err = APP.slice(APP.indexOf('function onWatchError(err)'), APP.indexOf('function onFix(p)'));
  // Code 1 is terminal on iOS: there is no way back to the prompt from inside a
  // web page, so nothing will ever arrive on this callback again.
  assert.match(err, /if \(err\?\.code === 1\) stopWatch\(\);/);
  // Every other code is a fix that did not turn up, and the origin already on
  // screen is better than the Oval. Nothing is thrown away for a timeout.
  assert.doesNotMatch(err, /useOrigin|ovalOrigin/);
});



test('the privacy page describes the watch, not the single fix it used to take', () => {
  // The page said "The app asks for it once and does not keep watching", which
  // this change makes false. A privacy page that is wrong about the sensor is
  // worse than no page, and it is the one document a suspicious student reads.
  const privacy = readFileSync(join(ROOT, 'privacy.html'), 'utf8');
  assert.doesNotMatch(privacy, /does not keep watching/);
  assert.doesNotMatch(privacy, /asks for it once/);
  // Wrapped at 80 columns like the rest of the file, so every match here is
  // whitespace-tolerant rather than pinned to where the line happens to break.
  assert.match(privacy, /followed while the app is on\s+screen/);
  // Both promises the code actually keeps: the watch stops with the page, and a
  // picked building is never followed.
  assert.match(privacy, /stops the moment you switch away or lock\s+the\s+phone/);
  assert.match(privacy, /never starts at all if you picked a building by\s+hand/);
});

test('refresh is still never on a timer', () => {
  // The watch is not a timer and must not become one. Nothing in js/app.js may
  // schedule a recompute: a list that re-sorts on a clock re-sorts under a
  // thumb, which is the comment refresh() carries and the reason every gate
  // above exists.
  const code = APP.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(code, /setInterval\(/);
  assert.doesNotMatch(code, /setTimeout\([^)]*refresh/);
  assert.match(APP, /\/\/ Recompute\. Never on a timer/);
});

// ---------------------------------------------------------------- the handle
//
// Everything above this line reads js/app.js as text, which is the best the
// suite could do while the handle lived there. Reviewed with 26 mutations, five
// survived: clearWatch(0), the missing double-start guard, the un-nulled handle,
// and both halves of the throttle. Every one is a battery or staleness bug that
// a green regex suite would have shipped. createWatch takes the geolocation
// object and the visibility predicate, so these run it for real.

function fakeGeo() {
  const calls = { watch: [], clear: [] };
  let next = 0;
  return {
    calls,
    watchPosition(onFix, onErr, opts) { calls.watch.push({ onFix, onErr, opts }); return next++; },
    clearWatch(id) { calls.clear.push(id); },
  };
}
const shown = () => true;
const gps = { lat: 39.9995, lon: -83.013, source: 'gps' };

test('the handle it clears is the handle it opened', () => {
  // clearWatch(0) passes every source scan ever written and stops nothing. It is
  // the headline battery risk in #87 and it survived the first suite.
  const geo = fakeGeo();
  geo.watchPosition = () => 7;
  const w = createWatch({ geolocation: () => geo, visible: shown, onFix() {}, onError() {} });
  w.start(gps);
  assert.equal(w.id, 7);
  w.stop();
  assert.deepEqual(geo.calls.clear, [7], 'the watch was cleared by a handle it never held');
});

test('a second start cannot open a second watch', () => {
  const geo = fakeGeo();
  const w = createWatch({ geolocation: () => geo, visible: shown, onFix() {}, onError() {} });
  assert.equal(w.start(gps), 'open');
  assert.equal(w.start(gps), 'already-open');
  assert.equal(w.start(gps), 'already-open');
  assert.equal(geo.calls.watch.length, 1, 'two live watches is twice the battery and invisible in testing');
});

test('stopping drops the handle, so the watch can come back', () => {
  const geo = fakeGeo();
  const w = createWatch({ geolocation: () => geo, visible: shown, onFix() {}, onError() {} });
  w.start(gps);
  w.stop();
  assert.equal(w.open, false);
  assert.equal(w.start(gps), 'open', 'a handle left set refuses every restart for the session');
  assert.equal(geo.calls.watch.length, 2);
});

test('a throw inside clearWatch still drops the handle', () => {
  const geo = fakeGeo();
  geo.clearWatch = () => { throw new Error('locked down'); };
  const w = createWatch({ geolocation: () => geo, visible: shown, onFix() {}, onError() {} });
  w.start(gps);
  assert.equal(w.stop(), 'stopped');
  assert.equal(w.open, false, 'a failed stop must not strand the handle');
});

test('a hidden page never opens a watch', () => {
  // The reachable leak: switch away inside the 8 s boot-fix window and follow()
  // lands on a backgrounded page, after visibilitychange has already fired.
  const geo = fakeGeo();
  const w = createWatch({ geolocation: () => geo, visible: () => false, onFix() {}, onError() {} });
  assert.equal(w.start(gps), 'hidden');
  assert.equal(geo.calls.watch.length, 0, 'a sensor held open on a phone in a pocket');
});

test('a picked origin is refused, and no origin at all is refused', () => {
  const geo = fakeGeo();
  const w = createWatch({ geolocation: () => geo, visible: shown, onFix() {}, onError() {} });
  assert.equal(w.start({ ...gps, source: 'picked' }), 'picked');
  assert.equal(w.start(null), 'no-origin');
  assert.equal(geo.calls.watch.length, 0);
});

test('the watch passes the options it is given straight to watchPosition', () => {
  const geo = fakeGeo();
  const w = createWatch({ geolocation: () => geo, visible: shown, onFix() {}, onError() {},
    options: { enableHighAccuracy: true, maximumAge: 0 } });
  w.start(gps);
  assert.equal(geo.calls.watch[0].opts.enableHighAccuracy, true);
  assert.equal(geo.calls.watch[0].opts.maximumAge, 0);
});

test('an unsupported or throwing geolocation leaves no handle behind', () => {
  const bare = createWatch({ geolocation: () => ({}), visible: shown, onFix() {}, onError() {} });
  assert.equal(bare.start(gps), 'unsupported');
  assert.equal(bare.open, false);
  const thrower = createWatch({ geolocation: () => ({ watchPosition() { throw new Error('no'); } }),
    visible: shown, onFix() {}, onError() {} });
  assert.equal(thrower.start(gps), 'threw');
  assert.equal(thrower.open, false, 'a throw must not leave the app believing a watch is live');
  assert.equal(thrower.stop(), 'closed');
});

test('js/app.js owns no watch handle of its own any more', () => {
  // The extraction is the point: a handle back in app.js is a handle only a
  // regex can see.
  assert.doesNotMatch(APP, /let watchId/, 'the handle is back in a file the tests cannot run');
  assert.match(APP, /createWatch\(\{/, 'app.js stopped using the state machine');
  assert.match(APP, /visible: \(\) =>/, 'the visibility predicate is not injected, so it cannot be tested');
});


test('only the home panel re-picks its best room when the student moves', () => {
  assert.equal(followAction({ screen: 'home' }), 'rank');
  for (const screen of ['room', 'search', 'building', 'about']) {
    assert.equal(followAction({ screen }), 'hold', screen);
  }
  assert.equal(followAction({ screen: 'home', dragging: true }), 'hold');
  assert.equal(followAction({ screen: 'home', selected: { id: 'X' } }), 'hold');
  assert.equal(followAction({ screen: 'home', picked: true }), 'stop');
});

test('privacy.html counts the JavaScript files and claims no map handoff', () => {
  const privacy = readFileSync(join(ROOT, 'privacy.html'), 'utf8');
  const files = readdirSync(join(ROOT, 'js')).filter((f) => f.endsWith('.js')).length;
  assert.match(privacy, new RegExp(`${files} JavaScript files`));
  assert.doesNotMatch(readFileSync(join(ROOT, 'js', 'app.js'), 'utf8'), /mapsHref/);
});
