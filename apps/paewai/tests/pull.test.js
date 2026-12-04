import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HOLD, LIMIT, SLOP, THRESHOLD, createPull, fingerFor, progress, rubber } from '../src/lib/pull.js';

test('rubber band: 1:1 at first, then less and less, never past the limit', () => {
  assert.equal(rubber(0), 0);
  assert.equal(rubber(-40), 0);
  assert.equal(rubber(NaN), 0);
  assert.ok(Math.abs(rubber(4) - 4) < 0.1, 'the first pixels follow the finger');
  let last = 0;
  let lastGain = Infinity;
  for (let dy = 20; dy <= 2000; dy += 20) {
    const r = rubber(dy);
    assert.ok(r > last, 'always moves with the finger');
    assert.ok(r - last <= lastGain + 1e-9, 'gives less the further it goes');
    assert.ok(r < LIMIT);
    lastGain = r - last;
    last = r;
  }
});

test('the threshold takes a comfortable thumb pull (about 90 px), and fingerFor inverts rubber', () => {
  const need = fingerFor(THRESHOLD);
  assert.ok(need > THRESHOLD && need < 110, `finger travel ${need}`);
  for (const o of [1, 30, THRESHOLD, 150]) assert.ok(Math.abs(rubber(fingerFor(o)) - o) < 1e-6);
  assert.equal(fingerFor(LIMIT), Infinity);
  assert.ok(HOLD < THRESHOLD);
});

test('progress fills the spinner by the threshold', () => {
  assert.equal(progress(0), 0);
  assert.equal(progress(THRESHOLD / 2), 0.5);
  assert.equal(progress(THRESHOLD * 2), 1);
});

test('pull past the threshold and let go = refresh; buzz once when it arms', () => {
  const p = createPull();
  assert.ok(p.start(100, 200));
  assert.equal(p.move(101, 205).phase, 'pending', 'inside the slop nothing is decided');
  const crossings = [];
  let r;
  for (let y = 210; y <= 200 + SLOP + fingerFor(THRESHOLD) + 30; y += 5) {
    r = p.move(100, y);
    if (r.crossed) crossings.push(r.crossed);
  }
  assert.equal(r.phase, 'armed');
  assert.deepEqual(crossings, ['armed']);
  assert.equal(p.end(), 'refresh');
  assert.equal(p.phase, 'refreshing');
  assert.equal(p.offset, HOLD);
  assert.equal(p.start(0, 0), false, 'no new pull while one is running');
  assert.equal(p.cancel(), false, 'a running refresh is not dropped');
  p.done();
  assert.equal(p.phase, 'idle');
  assert.ok(p.start(0, 0));
});

test('the content starts moving from 0 when the pull is recognised (no jump)', () => {
  const p = createPull();
  p.start(0, 0);
  const r = p.move(0, SLOP + 2);
  assert.equal(r.phase, 'pulling');
  assert.ok(r.offset > 0 && r.offset < 3, `offset ${r.offset}`);
});

test('going back under the threshold disarms; letting go there springs back', () => {
  const p = createPull();
  p.start(0, 0);
  p.move(0, 20);
  assert.equal(p.move(0, 300).crossed, 'armed');
  assert.equal(p.move(0, 40).crossed, 'disarmed');
  assert.equal(p.phase, 'pulling');
  assert.equal(p.end(), 'cancel');
  assert.equal(p.phase, 'idle');
  assert.equal(p.offset, 0);
});

test('sideways first (a task swipe) or upwards (scrolling) is left to the page', () => {
  const side = createPull();
  side.start(0, 0);
  assert.equal(side.move(30, 8).phase, 'idle');
  assert.equal(side.move(30, 200).phase, 'idle', 'stays out for the rest of the touch');
  assert.equal(side.end(), 'none');

  const up = createPull();
  up.start(0, 100);
  assert.equal(up.move(0, 80).phase, 'idle');

  const diagonal = createPull();
  diagonal.start(0, 0);
  assert.equal(diagonal.move(14, 15).phase, 'idle', 'a 45° drag is not a pull');

  const tap = createPull();
  tap.start(0, 0);
  tap.move(2, 3);
  assert.equal(tap.end(), 'none');
});

test('cancel drops a pull in progress', () => {
  const p = createPull();
  p.start(0, 0);
  p.move(0, 60);
  assert.equal(p.cancel(), true);
  assert.equal(p.phase, 'idle');
  assert.equal(p.move(0, 300).phase, 'idle');
});
