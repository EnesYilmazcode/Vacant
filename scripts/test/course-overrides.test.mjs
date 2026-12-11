// Offline. data/course-overrides.json moves a course the class search
// publishes with the wrong dates onto its real window before sessions exist.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { applyCourseOverrides, invert } from '../build-index.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const FULL = { startDate: '2026-08-25', endDate: '2026-12-09' };
const FIRST_HALF = { startDate: '2026-08-25', endDate: '2026-10-12' };

const record = (subject, catalogNumber, dates, facilityId = 'EC0206') => ({
  subject,
  catalogNumber,
  classNumber: '30023',
  component: 'Seminar',
  location: 'CS-COLMBUS',
  ...dates,
  m: {
    meetingNumber: 1,
    facilityId,
    facilityType: '1B',
    facilityGroup: false,
    facilityCapacity: 24,
    buildingCode: '035',
    room: '206',
    startTime: '11:30 am',
    endTime: '12:25 pm',
    monday: false,
    tuesday: false,
    wednesday: true,
    thursday: false,
    friday: false,
    saturday: false,
    sunday: false,
    standingMeetingPattern: 'W',
    ...dates,
  },
});

const OVERRIDE = { course: 'GENED 1201', term: '1268', ...FIRST_HALF, reason: 'first half only' };

test('an overridden course lands in the existing half-term session', () => {
  const harvest = [
    record('GENED', '1201', FULL),
    record('MATH', '1151', FULL, 'EC0208'),
    record('LAW', '7000', FIRST_HALF, 'EC0210'),
  ];
  const { records, hits } = applyCourseOverrides(harvest, [OVERRIDE], '1268');
  assert.equal(hits.get('GENED 1201'), 1);

  const { rooms, sessions, courses } = invert(records);
  assert.deepEqual(sessions, [
    ['2026-08-25', '2026-10-12'],
    ['2026-08-25', '2026-12-09'],
  ]);
  const [block] = rooms.EC0206.busy;
  assert.equal(courses[block[4]], 'GENED 1201');
  assert.deepEqual(sessions[block[3]], ['2026-08-25', '2026-10-12']);
  assert.deepEqual(sessions[rooms.EC0208.busy[0][3]], ['2026-08-25', '2026-12-09']);
});

test('an override is scoped to its term and never mutates the harvest', () => {
  const harvest = [record('GENED', '1201', FULL)];
  const { records, hits } = applyCourseOverrides(harvest, [OVERRIDE], '1272');
  assert.equal(records[0], harvest[0]);
  assert.equal(hits.size, 0);

  const applied = applyCourseOverrides(harvest, [OVERRIDE], '1268').records[0];
  assert.equal(applied.m.endDate, '2026-10-12');
  assert.equal(applied.endDate, '2026-10-12');
  assert.equal(harvest[0].m.endDate, '2026-12-09');
});

test('an override that matches nothing is reported, not silent', () => {
  const { hits } = applyCourseOverrides([record('MATH', '1151', FULL)], [OVERRIDE], '1268');
  assert.equal(hits.get('GENED 1201'), 0);
});

test('every checked-in override is complete and the shipped index honours it', () => {
  const { overrides } = JSON.parse(readFileSync(join(ROOT, 'data', 'course-overrides.json'), 'utf8'));
  assert.ok(overrides.length > 0);
  for (const o of overrides) {
    for (const k of ['course', 'term', 'startDate', 'endDate', 'reason']) {
      assert.equal(typeof o[k], 'string', `${o.course} ${k}`);
      assert.ok(o[k], `${o.course} ${k}`);
    }
    assert.ok(o.startDate <= o.endDate, o.course);

    const index = JSON.parse(readFileSync(join(ROOT, 'data', `rooms-${o.term}.json`), 'utf8'));
    const ci = index.courses.indexOf(o.course);
    let blocks = 0;
    for (const room of Object.values(index.rooms)) {
      for (const b of room.busy) {
        if (b[4] !== ci) continue;
        blocks++;
        assert.deepEqual(index.sessions[b[3]], [o.startDate, o.endDate], o.course);
      }
    }
    assert.ok(blocks > 0, `${o.course} has no blocks in rooms-${o.term}.json`);
  }
});
