// The first location fix and its honest fallbacks. The continuing watch lives
// in the application controller because accepted fixes can repaint several
// screens, but both paths share the boundary and origin helpers here.
import { safeGet } from './storage.js';

export const KEY_ORIGIN = 'vacant.origin';
export const OFF_CAMPUS_KM = 2.2;
export const OVAL = { lat: 39.9995, lon: -83.013 };
export const FIX_TIMEOUT_MS = 8000;
export const NO_WALK = 'No classroom close enough to walk to';
export const NO_WALK_OVAL = `${NO_WALK}, showing from the Oval`;

export const ovalOrigin = (now = Date.now) => ({
  ...OVAL,
  accuracy: null,
  source: 'oval',
  label: 'the Oval',
  at: now(),
});

// The documented 2.2 km walking boundary in the same flat conversion it was
// measured with. It describes what Vacant can rank, not where OSU property ends.
export const offCampus = (here) =>
  Math.hypot((here.lon - OVAL.lon) * 85, (here.lat - OVAL.lat) * 111) > OFF_CAMPUS_KM;

// A deliberate choice does not expire the way a sensor reading does.
export function pickedOrigin() {
  try {
    const raw = JSON.parse(safeGet(KEY_ORIGIN) ?? 'null');
    if (raw && Number.isFinite(raw.lat) && Number.isFinite(raw.lon)) {
      return { accuracy: 50, source: 'picked', ...raw };
    }
  } catch {
    // A corrupt key is the same as no key.
  }
  return null;
}

// How long the boot fix keeps listening for a better reading. A cold GPS chip
// needs a few seconds to beat wifi, and this ends well inside FIX_TIMEOUT_MS.
export const SAMPLE_MS = 5000;

// A reading this tight ends the wait early: 25 m is a third of a walk minute,
// so nothing a longer wait could bring would change a figure on screen.
export const GOOD_FIX_M = 25;

const accuracyOf = (position) => {
  const m = position?.coords?.accuracy;
  return Number.isFinite(m) ? m : Infinity;
};

// The first fix, sampled. A high accuracy watch runs for up to SAMPLE_MS and the
// tightest reading wins, beside a coarse one-shot that may answer from wifi or
// cache. The coarse reading only stands when the GPS never beats it.
export function locate({
  geolocation = globalThis.navigator?.geolocation,
  picked = pickedOrigin(),
  setTimer = globalThis.setTimeout,
  clearTimer = globalThis.clearTimeout,
  now = Date.now,
} = {}) {
  if (picked) return Promise.resolve({ origin: picked, note: null });

  const oval = ovalOrigin(now);
  return new Promise((resolve) => {
    let done = false;
    let best = null;
    let windowOver = false;
    let watchId = null;
    // Both requests count as live from the start, so a provider that errors
    // synchronously cannot end the race before the other one is asked.
    let watchLive = typeof geolocation?.watchPosition === 'function';
    let coarseLive = typeof geolocation?.getCurrentPosition === 'function';
    let lastError = null;

    const stopWatch = () => {
      watchLive = false;
      if (watchId == null) return;
      try {
        geolocation.clearWatch(watchId);
      } catch {
        // The handle is dropped either way.
      }
      watchId = null;
    };
    const finish = (origin, note) => {
      if (done) return;
      done = true;
      clearTimer(watchdog);
      clearTimer(sampling);
      stopWatch();
      resolve({ origin, note });
    };
    const reason = (error = {}) => (
      error.code === 1 ? 'Location is off'
      : error.code === 2 ? 'Location unavailable'
      : 'Location timed out'
    );
    const fail = (why) => finish(oval, `${why}, showing from the Oval`);
    const settle = () => {
      const here = { lon: best.coords.longitude, lat: best.coords.latitude };
      if (offCampus(here)) return finish(oval, NO_WALK_OVAL);
      finish(
        { ...here, accuracy: best.coords.accuracy, source: 'gps', label: null, at: now() },
        null,
      );
    };
    const consider = (position) => {
      if (done || !position?.coords) return;
      if (!best || accuracyOf(position) < accuracyOf(best)) best = position;
      if (windowOver || accuracyOf(best) <= GOOD_FIX_M) settle();
    };
    const lost = (error, highAccuracy) => {
      if (done) return;
      // Denied is denied for both requests, so there is nothing to wait for.
      if (error?.code === 1) return fail(reason(error));
      lastError = error;
      if (highAccuracy) {
        if (!watchLive) return;
        stopWatch();
        // The GPS gave up, so the coarse reading already in hand stands.
        if (best) return settle();
      } else {
        coarseLive = false;
      }
      if (!watchLive && !coarseLive) return best ? settle() : fail(reason(lastError));
    };

    const watchdog = setTimer(
      () => (best ? settle() : fail('Location timed out')),
      FIX_TIMEOUT_MS,
    );
    const sampling = setTimer(() => {
      windowOver = true;
      if (best) settle();
    }, SAMPLE_MS);

    if (!geolocation) return fail('No location on this device');

    if (watchLive) {
      try {
        const id = geolocation.watchPosition(
          consider,
          (error) => lost(error, true),
          // maximumAge 0: a cached reading is what the coarse request is for.
          { enableHighAccuracy: true, timeout: FIX_TIMEOUT_MS, maximumAge: 0 },
        );
        watchId = id;
        // A provider that answers synchronously may have finished already.
        if (done || !watchLive) stopWatch();
      } catch {
        watchLive = false;
      }
    }
    if (!done && coarseLive) {
      try {
        geolocation.getCurrentPosition(
          (position) => {
            coarseLive = false;
            consider(position);
            // Nothing left to sample, so the window would only delay the answer.
            if (!done && !watchLive) return best ? settle() : fail('Location unavailable');
          },
          (error) => lost(error, false),
          { enableHighAccuracy: false, timeout: FIX_TIMEOUT_MS, maximumAge: 60000 },
        );
      } catch {
        coarseLive = false;
      }
    }
    if (!done && !watchLive && !coarseLive) return best ? settle() : fail('Location is unavailable');
  });
}
