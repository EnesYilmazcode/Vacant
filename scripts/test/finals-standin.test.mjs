import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dayStrip } from '../../js/day.js';
import { isoDate, standInDate } from '../../js/state.js';

const index = { exams: { start: '2026-12-11', end: '2026-12-17' }, closed: { '2026-11-27': { state: 'offices-closed' } } };
const current = { instruction: ['2026-08-25', '2026-12-09'] };
const on = (iso) => isoDate(standInDate(new Date(`${iso}T11:05:00`), index, current));

test('finals week borrows the same weekday from the last week of classes', () => {
  assert.equal(on('2026-12-11'), '2026-12-04');
  assert.equal(on('2026-12-14'), '2026-12-07');
  assert.equal(on('2026-12-17'), '2026-12-03');
  // The reading day after the last class, before exams start.
  assert.equal(on('2026-12-10'), '2026-12-03');
});

test('ordinary days and the day after finals keep their own date and clock', () => {
  assert.equal(on('2026-12-08'), '2026-12-08');
  assert.equal(on('2026-12-18'), '2026-12-18');
  const d = standInDate(new Date('2026-12-11T11:05:00'), index, current);
  assert.equal(d.getHours() * 60 + d.getMinutes(), 665);
});

test('a borrowed day skips a closed one a week further back', () => {
  const ix = { ...index, closed: { '2026-12-04': { state: 'offices-closed' } } };
  assert.equal(isoDate(standInDate(new Date('2026-12-11T11:05:00'), ix, current)), '2026-11-27');
});

test('the strip places classes, shut hours and now inside 7 AM to 10 PM', () => {
  const s = dayStrip([[600, 660]], [480, 1080], 540);
  assert.deepEqual(s.busy, [[180 / 900, 240 / 900]]);
  assert.deepEqual(s.shut, [[0, 1 / 15], [11 / 15, 1]]);
  assert.equal(s.now, 2 / 15);
  assert.equal(dayStrip([], [420, 1320], 1400).now, null);
  assert.deepEqual(dayStrip([], null, 600).shut, [[0, 1]]);
});
