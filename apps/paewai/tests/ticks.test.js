import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../src/lib/store.js';
import * as K from '../src/lib/ticks.js';
import * as N from '../src/lib/notes.js';
import { settleMs, spring, springEasing } from '../src/motion.js';

const NOW = new Date(2026, 11, 4, 9, 0).getTime(); // Friday 4 Dec 2026
const base = () => {
  let s = S.emptyState();
  s = S.addTask(s, { text: 'โทรหาแม่', day: '2026-12-04' }, NOW - 3000);
  s = S.addTask(s, { text: 'กินยา', day: '2026-12-04', time: '08:00', repeat: 'daily' }, NOW - 2000);
  s = S.addTask(s, { text: 'ส่งงาน', day: '2026-12-04' }, NOW - 1000);
  return s;
};

test('a tick can be taken back exactly (plain task)', () => {
  const s = base();
  const id = s.tasks[0].id;
  const r = K.tickTask(s, id, NOW);
  assert.equal(r.state.tasks[0].done, true);
  assert.deepEqual(r.before, s.tasks[0]);
  const back = K.untickTask(r.state, r.before);
  assert.deepEqual(back, s);
});

test('a repeating task that rolled on comes back to the same day, streak and snooze', () => {
  let s = base();
  const id = s.tasks[1].id;
  s = S.snoozeTask(s, id, 10, NOW);
  const r = K.tickTask(s, id, NOW);
  const rolled = r.state.tasks[1];
  assert.equal(rolled.done, false, 'a repeating task is never done');
  assert.equal(rolled.day, '2026-12-05', 'moved on to tomorrow');
  assert.equal(rolled.streak, 1);
  assert.equal(rolled.snoozeAt, undefined);
  const back = K.untickTask(r.state, r.before);
  assert.deepEqual(back.tasks[1], s.tasks[1]);
  assert.deepEqual(back, s);
  // ticking again after the hold: the next round, as before
  assert.equal(K.tickTask(r.state, id, NOW).state.tasks[1].day, '2026-12-06');
});

test('an untick has nothing to hold, and a gone task is left alone', () => {
  const s = base();
  const id = s.tasks[0].id;
  const done = S.toggleDone(s, id, NOW);
  const r = K.tickTask(done, id, NOW);
  assert.equal(r.before, null);
  assert.equal(r.state.tasks[0].done, false);
  assert.deepEqual(K.tickTask(s, 'nope', NOW), { state: s, before: null });
  const gone = S.deleteTask(done, id);
  assert.equal(K.untickTask(gone, s.tasks[0]), gone);
  assert.equal(K.untickTask(s, null), s);
});

test('a held tick is drawn where it was, ticked, and does not count as open', () => {
  const s = base();
  const id = s.tasks[1].id;
  const r = K.tickTask(s, id, NOW);
  const after = r.state.tasks[1];
  const held = new Map([[id, { before: r.before, after }]]);
  const shown = K.heldTasks(r.state.tasks, held);
  assert.equal(shown[1].day, '2026-12-04', 'still on today');
  assert.equal(shown[1].held, true);
  assert.ok(K.shownDone(shown[1]));
  const today = S.taskViews({ ...r.state, tasks: shown }, '2026-12-04', 6).today;
  assert.deepEqual(today.map((t) => t.text), ['กินยา', 'โทรหาแม่', 'ส่งงาน'], 'kept in its place (timed first), not sorted to the end');
  assert.equal(K.openTasks(today).length, 2);
  // changed since the tick (an undo, an edit, a sync): shown as it now is
  const edited = S.editTask(r.state, id, { text: 'กินยาหลังอาหาร' });
  assert.equal(K.heldTasks(edited.tasks, held)[1].held, undefined);
  assert.equal(K.heldTasks(r.state.tasks, new Map()), r.state.tasks);
});

test('a ticked plain task held in place stays in its order', () => {
  const s = base();
  const id = s.tasks[0].id;
  const r = K.tickTask(s, id, NOW);
  const held = new Map([[id, { before: r.before, after: r.state.tasks[0] }]]);
  const list = (tasks) => S.taskViews({ ...r.state, tasks }, '2026-12-04', 6).today.map((t) => t.text);
  assert.deepEqual(list(K.heldTasks(r.state.tasks, held)), ['กินยา', 'โทรหาแม่', 'ส่งงาน']);
  assert.deepEqual(list(r.state.tasks), ['กินยา', 'ส่งงาน', 'โทรหาแม่'], 'released: done goes last');
});

test('shopping: a held tick stays in its section and is not counted', () => {
  let s = base();
  s = S.addShop(s, ['นม', 'ไข่'], NOW);
  const [milk, eggs] = s.shop;
  s = S.toggleShop(s, milk.id, NOW);
  const held = S.shopGroups(s, new Set([milk.id]));
  assert.ok(held.groups.some((g) => g.items.some((i) => i.id === milk.id && i.done)));
  assert.equal(held.bought.length, 0);
  assert.equal(held.open, 1);
  const free = S.shopGroups(s);
  assert.deepEqual(free.bought.map((i) => i.id), [milk.id]);
  assert.equal(free.open, 1);
  // tapping again in time takes it back
  assert.equal(S.toggleShop(s, milk.id, NOW).shop.find((i) => i.id === milk.id).done, false);
  assert.equal(eggs.done, false);
});

test('checklists: a held item stays among the open ones; toggling twice gives the same text', () => {
  const text = '[ ] นม\n[ ] ไข่\n[x] ขนมปัง';
  const ticked = N.toggleItem(text, 0);
  const items = N.listItems(ticked);
  const { open, done } = K.splitItems(items, new Set([0]));
  assert.deepEqual(open.map((i) => i.text), ['นม', 'ไข่']);
  assert.deepEqual(done.map((i) => i.text), ['ขนมปัง']);
  assert.deepEqual(K.splitItems(items, null).open.map((i) => i.text), ['ไข่']);
  assert.equal(N.toggleItem(ticked, 0), text);
  const keyed = K.splitItems(items, new Set(['m:1:0']), (_, i) => `m:1:${i}`);
  assert.equal(keyed.open.length, 2);
});

test('springs settle at 1 and only overshoot a little', () => {
  for (const [r, d] of [[0.42, 0.86], [0.45, 0.68], [0.5, 0.9], [0.3, 1]]) {
    const ms = settleMs(r, d);
    assert.ok(ms > 150 && ms < 1500, `${r}/${d}: ${ms} ms`);
    assert.ok(Math.abs(spring(ms / 1000, r, d) - 1) < 0.005);
    let max = 0;
    for (let t = 0; t < ms / 1000; t += 0.01) max = Math.max(max, spring(t, r, d));
    assert.ok(max < 1.08, `overshoot ${max}`);
  }
  assert.equal(spring(0), 0);
  const e = springEasing();
  assert.match(e.easing, /^linear\(0, [\d., ]+, 1\)$/);
});
