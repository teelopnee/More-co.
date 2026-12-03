import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../src/lib/mindmap.js';
import * as L from '../src/lib/maplinks.js';
import * as H from '../src/lib/history.js';
import * as S from '../src/lib/store.js';
import * as Y from '../src/lib/sync.js';
import * as C from '../src/lib/claude.js';

const NOW = new Date(2026, 11, 3, 9, 0).getTime(); // Thu 3 Dec 2026, 09:00 local
const texts = (map, parentText) => {
  const p = map.nodes.find((n) => n.text === parentText);
  return M.childrenOf(map, p.id).map((n) => n.text);
};
const nodeBy = (map, text) => map.nodes.find((n) => n.text === text);

/** A map from an outline, saved in a fresh state. */
function withMap(outline, state = S.emptyState()) {
  const map = M.fromOutline(outline, 'แมป', NOW);
  return { state: S.saveMap(state, map), map };
}

// ---- links in node ids ---------------------------------------------------------------------

test('a link lives in the node id and reads back', () => {
  const id = M.linkId('task', 'mf2abc01xyz9');
  assert.match(id, /^t~mf2abc01xyz9~[a-z0-9]{4}$/);
  assert.deepEqual(M.linkOf(id), { kind: 'task', id: 'mf2abc01xyz9' });
  assert.deepEqual(M.linkOf({ id: M.linkId('memo', 'a~b') }), { kind: 'memo', id: 'a~b' });
  assert.equal(M.linkOf('n1234abcd'), null);
  assert.equal(M.linkId('task', 'x'.repeat(57)), null, 'ids stay within the 64 characters older versions keep');
  assert.equal(M.linkId('shop', 'abc'), null);
});

test('setLink renames a node and its children follow', () => {
  const { map } = withMap('# ราก\n- งาน\n  - ย่อย');
  const res = M.setLink(map, nodeBy(map, 'งาน').id, 'task', 'task1');
  assert.deepEqual(M.linkOf(res.id), { kind: 'task', id: 'task1' });
  assert.deepEqual(texts(res.map, 'งาน'), ['ย่อย']);
  const back = M.setLink(res.map, res.id, null);
  assert.equal(M.linkOf(back.id), null);
  assert.deepEqual(texts(back.map, 'งาน'), ['ย่อย']);
});

// ---- XMind-style editing -------------------------------------------------------------------

test('sibling before, parent topic (Ctrl+Enter)', () => {
  const { map } = withMap('# ราก\n- ก\n- ข\n- ค');
  const before = M.addSibling(map, nodeBy(map, 'ข').id, 'ก½', { before: true });
  assert.deepEqual(texts(before.map, 'ราก'), ['ก', 'ก½', 'ข', 'ค']);
  const wrapped = M.addParent(map, [nodeBy(map, 'ข').id, nodeBy(map, 'ค').id], 'กลุ่ม');
  assert.deepEqual(texts(wrapped.map, 'ราก'), ['ก', 'กลุ่ม']);
  assert.deepEqual(texts(wrapped.map, 'กลุ่ม'), ['ข', 'ค']);
  assert.equal(M.addParent(map, [M.rootOf(map).id]).id, null, 'the main topic has no parent to add');
});

test('drag and drop: onto a node, before and after it, never into itself', () => {
  const { map } = withMap('# ราก\n- ก\n  - ก1\n- ข\n- ค');
  const a = nodeBy(map, 'ก').id;
  const b = nodeBy(map, 'ข').id;
  const c = nodeBy(map, 'ค').id;
  const onto = M.moveNodes(map, [c], a, 'child');
  assert.deepEqual(texts(onto, 'ก'), ['ก1', 'ค']);
  const before = M.moveNodes(map, [c], a, 'before');
  assert.deepEqual(texts(before, 'ราก'), ['ค', 'ก', 'ข']);
  const after = M.moveNodes(map, [a], b, 'after');
  assert.deepEqual(texts(after, 'ราก'), ['ข', 'ก', 'ค']);
  assert.deepEqual(texts(after, 'ก'), ['ก1'], 'children go along');
  assert.equal(M.moveNodes(map, [a], nodeBy(map, 'ก1').id, 'child'), map, 'not into its own branch');
  assert.equal(M.moveNodes(map, [M.rootOf(map).id], a), map, 'the main topic stays');
  assert.equal(M.moveNodes(map, [b], a, 'after'), map, 'already there: the same map');
  // several at once, a child of a moved node only moves with it
  const many = M.moveNodes(map, [b, c, nodeBy(map, 'ก1').id, a], b, 'child');
  assert.equal(many, map, 'dropping onto one of the moved nodes does nothing');
  const two = M.moveNodes(map, [b, c], a, 'child');
  assert.deepEqual(texts(two, 'ก'), ['ก1', 'ข', 'ค']);
});

test('outline Tab / Shift+Tab', () => {
  const { map } = withMap('# ราก\n- ก\n- ข\n  - ข1');
  const tabbed = M.indent(map, nodeBy(map, 'ข').id);
  assert.deepEqual(texts(tabbed, 'ก'), ['ข']);
  assert.deepEqual(texts(tabbed, 'ข'), ['ข1']);
  assert.equal(M.indent(map, nodeBy(map, 'ก').id), map, 'the first sibling has nothing above it');
  const out = M.outdent(map, nodeBy(map, 'ข1').id);
  assert.deepEqual(texts(out, 'ราก'), ['ก', 'ข', 'ข1']);
  assert.equal(M.outdent(map, nodeBy(map, 'ก').id), map, 'a main branch cannot go further out');
});

test('copy, paste, cut and duplicate keep links (a copy links to the same task)', () => {
  let { map } = withMap('# ราก\n- ก\n  - ก1\n- ข');
  map = M.setLink(map, nodeBy(map, 'ก1').id, 'task', 'T1').map;
  const clip = M.copyBranches(map, [nodeBy(map, 'ก').id, nodeBy(map, 'ก1').id]);
  assert.equal(clip.tops.length, 1, 'a child of a copied node is not copied twice');
  assert.equal(M.clipOutline(clip), '- ก\n  - ก1');
  const pasted = M.pasteBranches(map, nodeBy(map, 'ข').id, clip);
  assert.deepEqual(texts(pasted.map, 'ข'), ['ก']);
  const copies = pasted.map.nodes.filter((n) => n.text === 'ก1');
  assert.equal(copies.length, 2);
  assert.notEqual(copies[0].id, copies[1].id);
  assert.deepEqual(copies.map((n) => M.linkOf(n)?.id), ['T1', 'T1']);
  // cut: remove, then paste with the same ids
  const cutIds = clip.nodes.map((n) => n.id);
  const removed = M.removeNodes(map, [nodeBy(map, 'ก').id]);
  const moved = M.pasteBranches(removed, nodeBy(removed, 'ข').id, clip, { keepIds: true });
  assert.deepEqual(
    moved.map.nodes.filter((n) => cutIds.includes(n.id)).map((n) => n.id),
    cutIds,
  );
  const dup = M.duplicate(map, [nodeBy(map, 'ก').id]);
  assert.deepEqual(texts(dup.map, 'ราก'), ['ก', 'ก', 'ข'], 'the copy sits right after the original');
});

test('fold everything, open everything, outline rows', () => {
  const { map } = withMap('# ราก\n- ก\n  - ก1\n    - ก2\n- ข');
  const folded = M.setAllCollapsed(map, true);
  assert.deepEqual(M.flatten(folded).map((r) => r.node.text), ['ราก', 'ก', 'ข']);
  assert.equal(M.rootOf(folded).collapsed, undefined, 'the main topic stays open');
  const open = M.setAllCollapsed(folded, false);
  assert.deepEqual(M.flatten(open).map((r) => [r.node.text, r.depth, r.kids]), [['ราก', 0, 2], ['ก', 1, 1], ['ก1', 2, 1], ['ก2', 3, 0], ['ข', 1, 0]]);
  assert.equal(M.setAllCollapsed(open, false), open);
});

test('graft adds only what is new under a branch', () => {
  const { map } = withMap('# ราก\n- จองร้าน\n  - โทรถามโต๊ะ');
  const answer = M.fromOutline('# จองร้าน\n- โทรถามโต๊ะ\n  - ถามที่จอดรถ\n- จ่ายมัดจำ', 'x');
  const res = M.graft(map, nodeBy(map, 'จองร้าน').id, answer);
  assert.deepEqual(texts(res.map, 'จองร้าน'), ['โทรถามโต๊ะ', 'จ่ายมัดจำ']);
  assert.deepEqual(texts(res.map, 'โทรถามโต๊ะ'), ['ถามที่จอดรถ']);
  assert.equal(res.ids.length, 2);
});

test('a map rebuilt from an outline keeps the ids (and links) of branches with the same words', () => {
  let { map } = withMap('# ทริป\n- จองโรงแรม\n- ซื้อตั๋ว');
  map = M.setLink(map, nodeBy(map, 'ซื้อตั๋ว').id, 'task', 'T9').map;
  const fresh = M.fromOutline('# ทริปญี่ปุ่น\n- ที่พัก\n  - จองโรงแรม\n- เดินทาง\n  - ซื้อตั๋ว', 'x');
  const kept = M.adoptIds(fresh, map);
  assert.equal(M.rootOf(kept).id, M.rootOf(map).id);
  assert.deepEqual(M.linkOf(nodeBy(kept, 'ซื้อตั๋ว')), { kind: 'task', id: 'T9' });
  assert.equal(nodeBy(kept, 'จองโรงแรม').id, nodeBy(map, 'จองโรงแรม').id);
  assert.deepEqual(texts(kept, 'เดินทาง'), ['ซื้อตั๋ว'], 'children still hang under their new parents');
});

// ---- tasks and notes -----------------------------------------------------------------------

test('a big task becomes a map whose main topic is the task (once)', () => {
  let state = S.addTask(S.emptyState(), { text: 'จัดงานวันเกิดแม่' }, NOW);
  const task = state.tasks[0];
  const res = L.taskMap(state, task.id, NOW);
  assert.ok(res.created);
  const map = res.state.maps[0];
  assert.deepEqual(map.source, { kind: 'task', id: task.id });
  assert.deepEqual(M.linkOf(M.rootOf(map)), { kind: 'task', id: task.id });
  assert.equal(M.titleOf(map), 'จัดงานวันเกิดแม่');
  const again = L.taskMap(res.state, task.id, NOW);
  assert.equal(again.created, false);
  assert.equal(again.mapId, map.id);
  assert.equal(again.state, res.state);
});

test('tasks, ideas and notes mixed into one map', () => {
  let state = S.addTask(S.emptyState(), { text: 'โทรหาร้านเค้ก' }, NOW);
  state = S.addMemo(state, { title: 'ธีมงาน', list: true, text: '[ ] สีพาสเทล\n[x] ลูกโป่ง' }, NOW + 1);
  state = S.addMemo(state, 'ไอเดีย: ทำวิดีโอรวมรูป', NOW + 2);
  const picks = [{ kind: 'task', id: state.tasks[0].id }, { kind: 'memo', id: state.memos[1].id }, { kind: 'memo', id: state.memos[0].id }, { kind: 'task', id: 'gone' }];
  const res = L.combine(state, picks, { title: 'งานวันเกิด' }, NOW);
  const map = res.state.maps.find((m) => m.id === res.mapId);
  assert.equal(M.titleOf(map), 'งานวันเกิด');
  assert.deepEqual(texts(map, 'งานวันเกิด'), ['โทรหาร้านเค้ก', 'ธีมงาน', 'ไอเดีย: ทำวิดีโอรวมรูป']);
  assert.deepEqual(texts(map, 'ธีมงาน'), ['สีพาสเทล', 'ลูกโป่ง'], "a checklist's items hang under it");
  assert.deepEqual(texts(map, 'ไอเดีย: ทำวิดีโอรวมรูป'), [], 'a one-line idea has nothing under it');
  assert.deepEqual(res.ids.map((id) => M.linkOf(id).kind), ['task', 'memo', 'memo']);
  // into a map that is there already, under a chosen branch
  const more = S.addTask(res.state, { text: 'ส่งการ์ดเชิญ' }, NOW + 3);
  const into = L.combine(more, [{ kind: 'task', id: more.tasks.at(-1).id }], { into: map.id, under: nodeBy(map, 'ธีมงาน').id }, NOW);
  assert.deepEqual(texts(into.state.maps.find((m) => m.id === map.id), 'ธีมงาน'), ['สีพาสเทล', 'ลูกโป่ง', 'ส่งการ์ดเชิญ']);
  assert.equal(into.state.maps.length, 1);
});

test('a whole branch as tasks: ends are ticked, dates become the day', () => {
  const { state, map } = withMap('# งานวันเกิดแม่\n- จองร้าน\n  - โทรถามโต๊ะ พรุ่งนี้ 10 โมง\n  - จ่ายมัดจำ\n- ซื้อเค้ก');
  const rows = L.branchRows(map, nodeBy(map, 'จองร้าน').id, NOW);
  assert.deepEqual(rows.map((r) => [r.text, r.depth, r.checked]), [['จองร้าน', 0, false], ['โทรถามโต๊ะ พรุ่งนี้ 10 โมง', 1, true], ['จ่ายมัดจำ', 1, true]]);
  assert.deepEqual(rows[1].when, { day: '2026-12-04', time: '10:00', repeat: null, text: 'โทรถามโต๊ะ' });
  const leaf = L.branchRows(map, nodeBy(map, 'ซื้อเค้ก').id, NOW);
  assert.equal(leaf.length, 1);
  assert.ok(leaf[0].checked);

  const res = L.toTasks(state, map.id, rows.filter((r) => r.checked).map((r) => r.id), NOW);
  assert.equal(res.tasks.length, 2);
  const call = res.state.tasks.find((t) => t.text === 'โทรถามโต๊ะ');
  assert.equal(call.day, '2026-12-04');
  assert.equal(call.time, '10:00');
  const after = res.state.maps[0];
  assert.deepEqual(texts(after, 'จองร้าน'), ['โทรถามโต๊ะ', 'จ่ายมัดจำ'], 'the date words move into the task');
  assert.deepEqual(M.linkOf(nodeBy(after, 'โทรถามโต๊ะ')), { kind: 'task', id: call.id });
  // linked branches are skipped the next time
  const twice = L.toTasks(res.state, map.id, [nodeBy(after, 'โทรถามโต๊ะ').id], NOW);
  assert.equal(twice.tasks.length, 0);
  assert.equal(twice.state, res.state);
  assert.equal(L.branchRows(after, nodeBy(after, 'จองร้าน').id, NOW).filter((r) => r.checked).length, 0);
});

test('a branch as a note: one line, an outline, or a checklist', () => {
  const { state, map } = withMap('# แมป\n- จองร้าน\n  - โทรถามโต๊ะ\n  - จ่ายมัดจำ\n    - โอนผ่านแอป');
  const id = nodeBy(map, 'จองร้าน').id;
  assert.deepEqual(L.branchMemo(map, id), { text: 'จองร้าน' });
  assert.deepEqual(L.branchMemo(map, id, { whole: true }), { title: 'จองร้าน', text: '- โทรถามโต๊ะ\n- จ่ายมัดจำ\n  - โอนผ่านแอป' });
  assert.deepEqual(L.branchMemo(map, id, { whole: true, list: true }), { title: 'จองร้าน', list: true, text: '[ ] โทรถามโต๊ะ\n[ ] จ่ายมัดจำ\n[ ] โอนผ่านแอป' });
  const res = L.toMemo(state, map.id, id, { whole: true, list: true }, NOW);
  const memo = res.state.memos.find((m) => m.id === res.memoId);
  assert.equal(memo.title, 'จองร้าน');
  assert.ok(memo.list);
  const after = res.state.maps[0];
  assert.deepEqual(M.linkOf(res.id), { kind: 'memo', id: memo.id });
  assert.deepEqual(texts(after, 'จองร้าน'), ['โทรถามโต๊ะ', 'จ่ายมัดจำ'], 'the branches stay in the map');
});

test('what a linked branch shows: done, day, missing', () => {
  let state = S.addTask(S.emptyState(), { text: 'จ่ายมัดจำ', day: '2026-12-05', time: '09:00' }, NOW);
  const t = state.tasks[0];
  const node = { id: M.linkId('task', t.id), parent: 'r', text: 'จ่ายมัดจำ' };
  assert.deepEqual(L.linkInfo(state, node), { kind: 'task', id: t.id, missing: false, done: false, day: '2026-12-05', time: '09:00', repeat: null, text: 'จ่ายมัดจำ' });
  state = S.toggleDone(state, t.id, NOW);
  assert.equal(L.linkInfo(state, node).done, true);
  assert.equal(L.linkInfo(S.deleteTask(state, t.id), node).missing, true);
  assert.equal(L.linkInfo(state, { id: 'n1', text: 'x' }), null);
});

test('renaming a linked branch renames its task or note, and the other way round', () => {
  let state = S.addTask(S.emptyState(), { text: 'โทรถามโต๊ะ' }, NOW);
  state = S.addMemo(state, { title: 'ธีมงาน', text: 'สีพาสเทล' }, NOW);
  state = S.addMemo(state, 'ไอเดียคลิป', NOW);
  const [idea, theme] = state.memos;
  const res = L.combine(state, [{ kind: 'task', id: state.tasks[0].id }, { kind: 'memo', id: theme.id }, { kind: 'memo', id: idea.id }], { title: 'แมป' }, NOW);
  const before = res.state.maps[0];
  const renamed = { ...before, nodes: before.nodes.map((n) => ({ ...n, text: { โทรถามโต๊ะ: 'โทรถามโต๊ะ 6 ที่', ธีมงาน: 'ธีมสีพาสเทล', ไอเดียคลิป: 'ไอเดียคลิปสั้น' }[n.text] ?? n.text })) };
  const pushed = L.pushTexts(S.saveMap(res.state, renamed), before, renamed, NOW);
  assert.equal(pushed.tasks[0].text, 'โทรถามโต๊ะ 6 ที่');
  assert.equal(pushed.memos.find((m) => m.id === theme.id).title, 'ธีมสีพาสเทล', 'a note with a title: the title');
  assert.equal(pushed.memos.find((m) => m.id === theme.id).text, 'สีพาสเทล', 'its text is left alone');
  assert.equal(pushed.memos.find((m) => m.id === idea.id).text, 'ไอเดียคลิปสั้น', 'a one-line note: its line');
  // edited in the task list → the branch follows
  const edited = S.editTask(pushed, pushed.tasks[0].id, { text: 'โทรจองโต๊ะ' });
  const synced = L.syncTexts(edited);
  assert.ok(nodeBy(synced.maps[0], 'โทรจองโต๊ะ'));
  assert.equal(L.syncTexts(synced), synced, 'nothing to change: the same state');
  assert.deepEqual(L.mapsWith(synced, 'task', pushed.tasks[0].id).map((x) => x.map.id), [before.id]);
});

// ---- undo / redo ---------------------------------------------------------------------------

test('undo and redo put back only what the step changed', () => {
  let state = S.addTask(S.emptyState(), { text: 'งานเดิม' }, NOW);
  const { map } = withMap('# แมป\n- ก\n- ข', state);
  state = S.saveMap(state, map);
  const hist = new H.History();
  const res = L.toTasks(state, map.id, [nodeBy(map, 'ก').id], NOW);
  const step = hist.push(H.diff(state, res.state), 'เป็นงาน');
  assert.deepEqual(Object.keys(step.patch).sort(), ['maps', 'tasks']);
  // something else happens meanwhile (a reminder ticked): undo leaves it
  const meanwhile = S.toggleDone(res.state, res.state.tasks[0].id, NOW);
  const undone = hist.undo(meanwhile).state;
  assert.equal(undone.tasks.length, 1);
  assert.equal(undone.tasks[0].done, true, 'the other change stays');
  assert.equal(undone.maps[0], map);
  assert.ok(hist.canRedo);
  const redone = hist.redo(undone).state;
  assert.equal(redone.tasks.length, 2);
  assert.ok(M.linkOf(redone.maps[0].nodes.find((n) => n.text === 'ก')));
  // a toast's เลิกทำ undoes its own step after another one, if that one left its items alone
  const withNote = S.addMemo(redone, 'โน้ตใหม่', NOW);
  const other = hist.push(H.diff(redone, withNote));
  const back = hist.undoStep(withNote, step);
  assert.equal(back.state.tasks.length, 1);
  assert.equal(back.state.memos.length, 1, 'the later step stays');
  assert.ok(hist.past.includes(other));
  assert.ok(!hist.past.includes(step));
  assert.equal(H.diff(state, state), null);
});

test('a toast cannot undo a step whose map was changed later; a sync that changed it clears ↶', () => {
  const { state, map } = withMap('# แมป\n- ก');
  const hist = new H.History();
  const a = S.saveMap(state, M.addChild(map, M.rootOf(map).id, 'ข').map);
  const first = hist.push(H.diff(state, a), 'เพิ่ม');
  const b = S.saveMap(a, M.renameNode(a.maps[0], M.rootOf(map).id, 'แมปใหม่'));
  hist.push(H.diff(a, b), 'แก้');
  assert.equal(hist.undoStep(b, first), null, 'it would also undo the rename');
  assert.ok(hist.fits(b));
  // another device renamed a branch of the same map: undoing would lose that
  const synced = S.saveMap(b, M.renameNode(b.maps[0], nodeBy(b.maps[0], 'ก').id, 'กก'));
  assert.equal(hist.fits(synced), false);
  // only a new updatedAt (the same map saved again): still fits
  assert.ok(hist.fits(S.saveMap(b, { ...b.maps[0], updatedAt: NOW + 5 })));
});

test('a new topic and its first words are one step; Escape on it leaves none', () => {
  const { state, map } = withMap('# แมป');
  const hist = new H.History();
  const added = M.addChild(map, M.rootOf(map).id);
  const s1 = S.saveMap(state, added.map);
  hist.push(H.diff(state, s1), 'เพิ่มหัวข้อย่อย');
  const s2 = S.saveMap(s1, M.renameNode(added.map, added.id, 'จองร้าน'));
  hist.merge(H.diff(s1, s2));
  assert.equal(hist.past.length, 1);
  assert.equal(hist.undo(s2).state.maps[0].nodes.length, 1);
  // Escape: the add and the removal cancel out
  const h2 = new H.History();
  h2.push(H.diff(state, s1), 'เพิ่มหัวข้อย่อย');
  const s3 = S.saveMap(s1, { ...M.removeNode(added.map, added.id), updatedAt: map.updatedAt });
  h2.merge(H.diff(s1, s3));
  assert.equal(h2.past.length, 0);
  assert.equal(h2.canUndo, false);
});

test('join makes two patches one step', () => {
  const a = S.addTask(S.emptyState(), { text: 'ก' }, NOW);
  const b = S.editTask(a, a.tasks[0].id, { text: 'ข' });
  const c = S.editTask(b, a.tasks[0].id, { text: 'ค' });
  const joined = H.join(H.diff(S.emptyState(), b), H.diff(b, c));
  assert.equal(joined.tasks.length, 1);
  assert.equal(joined.tasks[0].before, null);
  assert.equal(joined.tasks[0].after.text, 'ค');
});

// ---- older versions and later versions -------------------------------------------------------

// What versions before this one kept of each item when they read the sync file.
const OLD = {
  tasks: ['id', 'text', 'day', 'time', 'done', 'doneAt', 'createdAt', 'alerted', 'repeat', 'streak', 'lastDoneAt', 'snoozeAt', 'updatedAt'],
  memos: ['id', 'text', 'pinned', 'title', 'color', 'labels', 'images', 'list', 'archived', 'trashedAt', 'createdAt', 'updatedAt'],
  map: ['id', 'nodes', 'source', 'layout', 'createdAt', 'updatedAt'],
  node: ['id', 'parent', 'text', 'collapsed', 'at'],
};
const only = (item, keys) => Object.fromEntries(Object.entries(item).filter(([k]) => keys.includes(k)));
const oldDevice = (file) => ({
  ...file,
  tasks: file.tasks.map((t) => only(t, OLD.tasks)),
  memos: file.memos.map((m) => only(m, OLD.memos)),
  maps: file.maps.map((m) => ({ ...only(m, OLD.map), nodes: m.nodes.map((n) => only(n, OLD.node)) })),
});

test('an older device that syncs keeps every link (they need no field it would drop)', () => {
  let state = S.addTask(S.emptyState(), { text: 'จัดงาน' }, NOW);
  state = L.taskMap(state, state.tasks[0].id, NOW).state;
  const map = state.maps[0];
  state = S.saveMap(state, M.addChild(map, M.rootOf(map).id, 'จองร้าน พรุ่งนี้').map);
  state = L.toTasks(state, map.id, [nodeBy(state.maps[0], 'จองร้าน พรุ่งนี้').id], NOW).state;
  state = S.addMemo(state, 'ไอเดีย', NOW);
  state = L.combine(state, [{ kind: 'memo', id: state.memos[0].id }], { into: map.id }, NOW).state;
  const file = JSON.parse(Y.serialize(state));
  const after = S.sanitize(JSON.parse(Y.serialize(S.sanitize(oldDevice(file)))));
  const links = (s) => s.maps[0].nodes.map((n) => L.linkInfo(s, n)).filter(Boolean).map((i) => `${i.kind}:${i.missing}`);
  assert.deepEqual(links(after), links(state));
  assert.deepEqual(links(state), ['task:false', 'task:false', 'memo:false']);
  assert.deepEqual(after.maps[0].source, state.maps[0].source);
});

test('fields this version does not know are kept (for later versions)', () => {
  const raw = {
    tasks: [{ id: 't1', text: 'ก', day: null, createdAt: 1, updatedAt: 1, priority: 2, __proto__: { bad: 1 } }],
    memos: [{ id: 'm1', text: 'ข', createdAt: 1, updatedAt: 1, mood: 'happy' }],
    maps: [{ id: 'map1', nodes: [{ id: 'r', parent: null, text: 'ราก', marker: 'star' }, { id: 'a', parent: 'r', text: 'ก', color: '#f00' }], layout: 'org', relations: [{ from: 'a', to: 'r' }], createdAt: 1, updatedAt: 1 }],
  };
  const s = S.sanitize(JSON.parse(JSON.stringify(raw)));
  assert.equal(s.tasks[0].priority, 2);
  assert.equal(s.memos[0].mood, 'happy');
  assert.equal(s.maps[0].nodes[0].marker, 'star');
  assert.equal(s.maps[0].nodes[1].color, '#f00');
  assert.deepEqual(s.maps[0].relations, [{ from: 'a', to: 'r' }]);
  assert.equal(s.maps[0].layout, 'org');
  // they survive the sync file and editing
  const again = S.sanitize(JSON.parse(Y.serialize(s)));
  assert.equal(again.tasks[0].priority, 2);
  assert.equal(S.patchMemo(again, 'm1', { text: 'ข ใหม่' }).memos[0].mood, 'happy');
  assert.equal(M.renameNode(again.maps[0], 'a', 'กก').nodes[1].color, '#f00');
  assert.equal({}.bad, undefined);
});

// ---- AI prompts for a branch -----------------------------------------------------------------

test('a branch prompt marks the branch, lists what is there, and asks for an outline', () => {
  const { map } = withMap('# งานวันเกิดแม่\n- จองร้าน\n  - โทรถามโต๊ะ\n- ซื้อเค้ก');
  const p = C.branchPrompt(map, nodeBy(map, 'จองร้าน').id, 'steps', { today: '3 ธ.ค. 2569' });
  assert.match(p, /- จองร้าน {3}⟵ กิ่งนี้/);
  assert.match(p, /ไม่ต้องเขียนซ้ำ: โทรถามโต๊ะ/);
  assert.match(p, /คำกริยา/);
  assert.match(p, /# จองร้าน\n- กิ่งใหม่/);
  const regroup = C.branchPrompt(map, null, 'regroup');
  assert.match(regroup, /ห้ามแก้หรือย่อ/);
  assert.doesNotMatch(regroup, /⟵/);
  // an answer pasted back grows only that branch
  const answer = 'ได้เลย\n```\n# จองร้าน\n- โทรถามโต๊ะ\n- จ่ายมัดจำ 15/12\n```';
  const outline = C.readPasted(answer).outline;
  const res = M.graft(map, nodeBy(map, 'จองร้าน').id, M.fromOutline(outline, 'จองร้าน'));
  assert.deepEqual(texts(res.map, 'จองร้าน'), ['โทรถามโต๊ะ', 'จ่ายมัดจำ 15/12']);
});
