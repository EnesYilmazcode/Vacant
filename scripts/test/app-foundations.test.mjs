import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { WARP_BOTTOM, WARP_WIDTH, warpPower } from '../../js/card-photo.js';
import { FIX_TIMEOUT_MS, GOOD_FIX_M, NO_WALK_OVAL, OVAL, SAMPLE_MS, locate } from '../../js/location.js';

const APP = readFileSync(new URL('../../js/app.js', import.meta.url), 'utf8');

test('the card controller imports both helpers it executes', () => {
  assert.match(
    APP,
    /import \{ desktopCardMode, drawCardPhoto \} from ['"]\.\/card-photo\.js['"]/,
  );
  assert.match(APP, /if \(desktopCardMode\(\)\) return;/);
});

test('the card warp stays straight when the source already fits', () => {
  assert.equal(warpPower(400, 300, 400, 300), 1);
});

test('the card warp derives its exponent from the chosen crop and bottom scale', () => {
  const width = 390;
  const height = 700;
  const sourceWidth = 1200 * WARP_WIDTH;
  const sourceHeight = 800;
  const power = warpPower(width, height, sourceWidth, sourceHeight);
  assert.ok(power > 1);
  assert.ok(Math.abs((height * sourceWidth) / (sourceHeight * power * width) - WARP_BOTTOM) < 1e-12);
});

const timers = { setTimer: () => 1, clearTimer: () => {} };

test('location falls back honestly when the browser has no provider', async () => {
  const result = await locate({ geolocation: null, picked: null, now: () => 42, ...timers });
  assert.equal(result.origin.source, 'oval');
  assert.equal(result.origin.at, 42);
  assert.match(result.note, /No location on this device/);
});

test('location accepts an on-campus fix and rejects an unreachable one', async () => {
  const provider = (coords) => ({ getCurrentPosition: (yes) => yes({ coords }) });
  const here = await locate({
    geolocation: provider({ latitude: OVAL.lat + 0.001, longitude: OVAL.lon, accuracy: 30 }),
    picked: null,
    now: () => 84,
    ...timers,
  });
  assert.equal(here.origin.source, 'gps');
  assert.equal(here.origin.at, 84);
  assert.equal(here.note, null);

  const far = await locate({
    geolocation: provider({ latitude: OVAL.lat + 0.1, longitude: OVAL.lon, accuracy: 30 }),
    picked: null,
    ...timers,
  });
  assert.equal(far.origin.source, 'oval');
  assert.equal(far.note, NO_WALK_OVAL);
});

// A provider whose callbacks the test fires by hand, and timers it runs by hand.
function fakeProvider() {
  const geo = { watches: [], shots: [], cleared: [] };
  geo.watchPosition = (yes, no, opts) => { geo.watches.push({ yes, no, opts }); return 40 + geo.watches.length; };
  geo.clearWatch = (id) => geo.cleared.push(id);
  geo.getCurrentPosition = (yes, no, opts) => geo.shots.push({ yes, no, opts });
  return geo;
}
function fakeTimers() {
  const pending = new Map();
  let next = 1;
  return {
    setTimer: (fn, ms) => { pending.set(next, { fn, ms }); return next++; },
    clearTimer: (id) => pending.delete(id),
    fire(ms) {
      for (const [id, t] of pending) if (t.ms === ms) { pending.delete(id); t.fn(); }
    },
    pending,
  };
}
const at = (accuracy, dLat = 0.001) => ({ coords: { latitude: OVAL.lat + dLat, longitude: OVAL.lon, accuracy } });

test('the boot fix asks for high accuracy with no cache, inside the watchdog', () => {
  assert.ok(SAMPLE_MS < FIX_TIMEOUT_MS, 'the sampling window outlasts the watchdog');
  const geo = fakeProvider();
  locate({ geolocation: geo, picked: null, ...fakeTimers() });
  assert.equal(geo.watches.length, 1);
  assert.equal(geo.watches[0].opts.enableHighAccuracy, true);
  assert.equal(geo.watches[0].opts.maximumAge, 0);
  assert.equal(geo.shots[0].opts.enableHighAccuracy, false);
});

test('a good fix ends the sampling early and clears the watch', async () => {
  const geo = fakeProvider();
  const timers = fakeTimers();
  const got = locate({ geolocation: geo, picked: null, now: () => 7, ...timers });
  geo.watches[0].yes(at(80));
  geo.watches[0].yes(at(GOOD_FIX_M, 0.002));
  const { origin, note } = await got;
  assert.equal(note, null);
  assert.equal(origin.source, 'gps');
  assert.equal(origin.accuracy, GOOD_FIX_M);
  assert.equal(origin.lat, OVAL.lat + 0.002);
  assert.deepEqual(geo.cleared, [41], 'the watch was left running');
  assert.equal(timers.pending.size, 0, 'a timer outlived the answer');
});

test('without a good fix the window ends on the most accurate one seen', async () => {
  const geo = fakeProvider();
  const timers = fakeTimers();
  const got = locate({ geolocation: geo, picked: null, ...timers });
  geo.shots[0].yes(at(400, 0.003));
  geo.watches[0].yes(at(90));
  geo.watches[0].yes(at(60, 0.002));
  geo.watches[0].yes(at(120));
  let settled = false;
  got.then(() => { settled = true; });
  await Promise.resolve();
  assert.equal(settled, false, 'answered before the window closed');
  timers.fire(SAMPLE_MS);
  const { origin } = await got;
  assert.equal(origin.accuracy, 60);
  assert.equal(origin.lat, OVAL.lat + 0.002);
  assert.deepEqual(geo.cleared, [41]);
});

test('a window that closes empty takes the next fix that arrives', async () => {
  const geo = fakeProvider();
  const timers = fakeTimers();
  const got = locate({ geolocation: geo, picked: null, ...timers });
  timers.fire(SAMPLE_MS);
  geo.watches[0].yes(at(200));
  assert.equal((await got).origin.accuracy, 200);
  assert.deepEqual(geo.cleared, [41]);
});

test('high accuracy failing falls back to the coarse fix', async () => {
  for (const code of [2, 3]) {
    const geo = fakeProvider();
    const got = locate({ geolocation: geo, picked: null, ...fakeTimers() });
    geo.shots[0].yes(at(350));
    geo.watches[0].no({ code });
    const { origin, note } = await got;
    assert.equal(note, null);
    assert.equal(origin.source, 'gps');
    assert.equal(origin.accuracy, 350);
    assert.deepEqual(geo.cleared, [41]);
  }
  // The same when the coarse fix lands after the GPS has given up.
  const geo = fakeProvider();
  const got = locate({ geolocation: geo, picked: null, ...fakeTimers() });
  geo.watches[0].no({ code: 3 });
  geo.shots[0].yes(at(350));
  assert.equal((await got).origin.accuracy, 350);
});

test('a denied permission still gives the Oval note', async () => {
  const geo = fakeProvider();
  const timers = fakeTimers();
  const got = locate({ geolocation: geo, picked: null, ...timers });
  geo.watches[0].no({ code: 1 });
  const { origin, note } = await got;
  assert.equal(origin.source, 'oval');
  assert.equal(note, 'Location is off, showing from the Oval');
  assert.deepEqual(geo.cleared, [41]);
  assert.equal(timers.pending.size, 0);
});

test('both requests failing gives the Oval with the reason', async () => {
  const geo = fakeProvider();
  const got = locate({ geolocation: geo, picked: null, ...fakeTimers() });
  geo.watches[0].no({ code: 2 });
  geo.shots[0].no({ code: 2 });
  assert.equal((await got).note, 'Location unavailable, showing from the Oval');
});

test('the watchdog answers with the Oval when nothing arrives, and clears the watch', async () => {
  const geo = fakeProvider();
  const timers = fakeTimers();
  const got = locate({ geolocation: geo, picked: null, ...timers });
  timers.fire(SAMPLE_MS);
  timers.fire(FIX_TIMEOUT_MS);
  const { origin, note } = await got;
  assert.equal(origin.source, 'oval');
  assert.equal(note, 'Location timed out, showing from the Oval');
  assert.deepEqual(geo.cleared, [41]);
});

test('a provider that answers synchronously still has its watch cleared', async () => {
  const geo = fakeProvider();
  geo.watchPosition = (yes) => { yes(at(5)); return 99; };
  const { origin } = await locate({ geolocation: geo, picked: null, ...fakeTimers() });
  assert.equal(origin.accuracy, 5);
  assert.deepEqual(geo.cleared, [99]);
  assert.equal(geo.shots.length, 0, 'asked for a coarse fix after the answer was in');
});

test('the best sampled fix still goes through the off-campus check', async () => {
  const geo = fakeProvider();
  const got = locate({ geolocation: geo, picked: null, ...fakeTimers() });
  geo.watches[0].yes(at(10, 0.1));
  const { origin, note } = await got;
  assert.equal(origin.source, 'oval');
  assert.equal(note, NO_WALK_OVAL);
});

test('a picked origin is honoured without asking for a position', async () => {
  const geo = fakeProvider();
  const picked = { lat: 1, lon: 2, source: 'picked' };
  const got = await locate({ geolocation: geo, picked, ...fakeTimers() });
  assert.equal(got.origin, picked);
  assert.equal(geo.watches.length + geo.shots.length, 0);
});
