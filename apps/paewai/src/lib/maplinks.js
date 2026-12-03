// Mind maps ⇄ tasks and notes. Pure functions on the whole app state:
//
//   taskMap        a big task as a map whose main topic is the task (to break it into branches)
//   combine        several tasks and notes (ideas are notes) as branches of one map
//   branchRows     what "ทั้งกิ่งเป็นงาน" offers to turn into tasks (a list to tick)
//   toTasks        branches → tasks (Thai dates in the text become the task's day and time)
//   branchMemo     a branch → a note (one line, an outline, or a checklist)
//   linkInfo       what a linked branch shows: ☐ / ✓ and the day, a note, or "no longer there"
//   pushTexts      a linked branch renamed in the map → its task or note renamed too
//   syncTexts      a task or note edited elsewhere → its branches show the new words
//
// A link is kept in the node id (lib/mindmap.js linkId), so nothing new is stored anywhere and
// older versions of the app keep the links when they sync.

import { parseWhen } from './dates.js';
import * as M from './mindmap.js';
import * as N from './notes.js';
import * as S from './store.js';
import * as Sum from './summarize.js';

// ---- notes as branches ---------------------------------------------------------------------

/** What a note is called on a branch: its title, else its first line. */
export function memoLabel(m) {
  if (m?.title?.trim()) return M.cleanText(m.title);
  const first = m?.list ? N.listItems(m.text)[0]?.text : String(m?.text ?? '').split('\n').find((l) => l.trim());
  return M.cleanText(first ?? '') || 'โน้ต';
}

const BULLET = /^(?:[-*+•]|\d{1,3}[.)]|#{1,6})\s/;

/**
 * A note as a mind map, without AI: a checklist or a bulleted note keeps its lines as branches;
 * longer text is read like a recording (lib/summarize.js); a few short lines become one branch
 * each. Null when there is too little to make branches of.
 */
export function memoMap(memo, now = Date.now()) {
  const text = (memo.list ? N.listItems(memo.text).map((it) => `- ${it.text}`).join('\n') : String(memo.text ?? '')).trim();
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const first = !memo.title && lines.length > 1 && lines[0].length <= 60 && !BULLET.test(lines[0]) ? lines[0] : '';
  const head = memo.title || first;
  if (lines.filter((l) => BULLET.test(l)).length >= 2) return M.fromOutline(text, head || 'โน้ต', now);
  const a = Sum.analyze(first ? lines.slice(1).join('\n') : text, { title: head || 'โน้ต', now: memo.updatedAt ?? now });
  if (a) return Sum.toMindMap(a, now);
  const rest = first ? lines.slice(1) : lines;
  if (rest.length >= 2 && rest.length <= 20 && rest.every((l) => l.length <= 120)) return M.fromOutline(rest.map((l) => `- ${l}`).join('\n'), head || 'โน้ต', now);
  return null;
}

// ---- making maps ---------------------------------------------------------------------------

/** The map made from a task (its main topic is the task), or a new one. → { state, mapId, created } */
export function taskMap(state, taskId, now = Date.now()) {
  const had = state.maps.find((m) => m.source?.kind === 'task' && m.source.id === taskId);
  if (had) return { state, mapId: had.id, created: false };
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return { state, mapId: null, created: false };
  const map = M.newMap(task.text, now);
  const rootId = M.linkId('task', taskId) ?? map.nodes[0].id;
  const made = { ...map, nodes: [{ ...map.nodes[0], id: rootId }], source: { kind: 'task', id: taskId } };
  return { state: S.saveMap(state, made), mapId: made.id, created: true };
}

/**
 * Tasks and notes as branches of one map: a new map titled `title`, or (with `into`) added under
 * `under` (default: the main topic) of a map there already. Each item becomes a linked branch; a
 * note's own lines or summary hang under it. → { state, mapId, ids (the new branches) }
 */
export function combine(state, picks, { title = '', into = null, under = null } = {}, now = Date.now()) {
  const found = picks
    .map((p) => ({ ...p, item: (p.kind === 'task' ? state.tasks : state.memos).find((x) => x.id === p.id) }))
    .filter((p) => p.item && (p.kind === 'task' || p.kind === 'memo'));
  let map = into ? state.maps.find((m) => m.id === into) : null;
  if (into && !map) return { state, mapId: null, ids: [] };
  if (!map) {
    const name = M.cleanText(title) || (found.length === 1 ? labelOf(found[0]) : `รวม ${found.length} เรื่อง`);
    map = M.newMap(name, now);
  }
  const parent = under && map.nodes.some((n) => n.id === under) ? under : M.rootOf(map).id;
  const taken = new Set(map.nodes.map((n) => n.id));
  const ids = [];
  for (const p of found) {
    const id = M.linkId(p.kind, p.id, taken) ?? null;
    if (!id) continue;
    taken.add(id);
    map = { ...map, nodes: [...map.nodes, { id, parent, text: labelOf(p) }] };
    ids.push(id);
    if (p.kind === 'memo' && hasBody(p.item)) {
      const sub = memoMap(p.item, now);
      // what hangs under it, without a line that only repeats the branch's own words
      if (sub) map = M.graft(map, id, { ...sub, nodes: sub.nodes.filter((n) => n.parent == null || n.text !== labelOf(p) || sub.nodes.some((c) => c.parent === n.id)) }).map;
    }
  }
  map = { ...map, nodes: map.nodes.map((n) => (n.id === parent && n.collapsed ? { ...n, collapsed: false } : n)), updatedAt: now };
  return { state: S.saveMap(state, map), mapId: map.id, ids };
}

const labelOf = (p) => (p.kind === 'task' ? M.cleanText(p.item.text) : memoLabel(p.item));

/** Whether a note has more than the line its branch shows (a one-line idea has nothing to hang under it). */
function hasBody(m) {
  if (m.list) return N.listItems(m.text).length > 0;
  const lines = String(m.text ?? '').split('\n').filter((l) => l.trim());
  return m.title?.trim() ? lines.length > 0 : lines.length > 1;
}

// ---- branches → tasks and notes ------------------------------------------------------------

/**
 * The branch `nodeId` and everything under it, as rows to tick before making tasks:
 * [{ id, text, depth, leaf, linked, when: { day, time, repeat, text } | null, checked }].
 * Ends of branches are ticked; topics that hold other branches and linked branches are not.
 */
export function branchRows(map, nodeId, now = Date.now()) {
  const nodes = M.subtree(map, nodeId);
  if (!nodes.length) return [];
  const base = M.pathOf(map, nodeId).length;
  const hasKids = new Set(map.nodes.map((n) => n.parent));
  return nodes.map((n) => {
    const p = parseWhen(n.text, now);
    const linked = !!M.linkOf(n);
    const leaf = !hasKids.has(n.id);
    return {
      id: n.id,
      text: n.text,
      depth: M.pathOf(map, n.id).length - base,
      leaf,
      linked,
      when: p.day ? { day: p.day, time: p.time, repeat: p.repeat, text: p.text } : null,
      checked: !linked && (leaf || nodes.length === 1),
    };
  });
}

/**
 * Turns branches into tasks, one each (already linked ones are skipped). Dates in a branch's words
 * become the task's day and time and leave the words, as when typing a task. The branches stay in
 * the map, linked to their tasks. → { state, tasks: [task ids], ids: [new node ids] }
 */
export function toTasks(state, mapId, nodeIds, now = Date.now()) {
  let map = state.maps.find((m) => m.id === mapId);
  if (!map) return { state, tasks: [], ids: [] };
  let next = state;
  const taken = new Set(map.nodes.map((n) => n.id));
  const rename = new Map();
  const words = new Map();
  const tasks = [];
  nodeIds.forEach((nid, i) => {
    const n = map.nodes.find((x) => x.id === nid);
    if (!n || M.linkOf(n)) return;
    const p = parseWhen(n.text, now);
    const before = next.tasks.length;
    next = S.addTask(next, { text: p.text, day: p.day, time: p.time, repeat: p.repeat }, now + i);
    if (next.tasks.length === before) return;
    const task = next.tasks.at(-1);
    const id = M.linkId('task', task.id, taken);
    if (!id) {
      next = S.deleteTask(next, task.id);
      return;
    }
    taken.add(id);
    rename.set(n.id, id);
    words.set(id, M.cleanText(task.text));
    tasks.push(task.id);
  });
  if (!tasks.length) return { state, tasks: [], ids: [] };
  map = M.renameIds(map, rename);
  map = { ...map, nodes: map.nodes.map((n) => (words.has(n.id) ? { ...n, text: words.get(n.id) } : n)), updatedAt: now };
  return { state: S.saveMap(next, map), tasks, ids: [...rename.values()] };
}

/**
 * The note a branch becomes: just its words, or (whole) the branch's words as the title and
 * everything under it as an outline ("- x", indented) or as a checklist (list: every line one item).
 */
export function branchMemo(map, nodeId, { whole = false, list = false } = {}) {
  const node = map.nodes.find((n) => n.id === nodeId);
  if (!node) return null;
  const under = whole ? M.subtree(map, nodeId).slice(1) : [];
  if (!under.length) return { text: node.text };
  if (list) return { title: node.text, list: true, text: N.listText(under.map((n) => ({ done: false, text: n.text }))) };
  const base = M.pathOf(map, nodeId).length;
  return { title: node.text, text: under.map((n) => `${'  '.repeat(M.pathOf(map, n.id).length - base - 1)}- ${n.text}`).join('\n') };
}

/** Makes the note and links the branch to it. → { state, memoId, id (the node's new id) } */
export function toMemo(state, mapId, nodeId, opts = {}, now = Date.now()) {
  const map = state.maps.find((m) => m.id === mapId);
  const node = map?.nodes.find((n) => n.id === nodeId);
  if (!node || M.linkOf(node)) return { state, memoId: null, id: nodeId };
  const memo = branchMemo(map, nodeId, opts);
  const memoId = S.uid(now);
  const next = S.addMemo(state, { ...memo, id: memoId }, now);
  if (!next.memos.some((m) => m.id === memoId)) return { state, memoId: null, id: nodeId };
  const linked = M.setLink(map, nodeId, 'memo', memoId);
  const label = memoLabel(next.memos.find((m) => m.id === memoId));
  const out = { ...linked.map, nodes: linked.map.nodes.map((n) => (n.id === linked.id ? { ...n, text: label } : n)) };
  return { state: S.saveMap(next, out), memoId, id: linked.id };
}

/** Unlinks a branch (the task or note stays). → { state, id } */
export function unlink(state, mapId, nodeId) {
  const map = state.maps.find((m) => m.id === mapId);
  if (!map) return { state, id: nodeId };
  const res = M.setLink(map, nodeId, null);
  return { state: S.saveMap(state, res.map), id: res.id };
}

// ---- what a linked branch shows ------------------------------------------------------------

/**
 * null for a plain branch; else { kind, id, missing } and for a task { done, day, time, repeat },
 * for a note { trashed, archived }. `missing`: deleted, or not synced to this device yet.
 */
export function linkInfo(state, node) {
  const link = M.linkOf(node);
  if (!link) return null;
  if (link.kind === 'task') {
    const t = state.tasks.find((x) => x.id === link.id);
    if (!t) return { ...link, missing: true };
    return { ...link, missing: false, done: !!t.done, day: t.day, time: t.time, repeat: t.repeat, text: t.text };
  }
  const m = state.memos.find((x) => x.id === link.id);
  if (!m) return { ...link, missing: true };
  return { ...link, missing: false, trashed: !!m.trashedAt, archived: !!m.archived, text: memoLabel(m) };
}

/** Maps that hold a branch linked to this task or note: [{ map, nodeId }] (a map made from it first). */
export function mapsWith(state, kind, id) {
  const out = [];
  for (const map of state.maps) {
    const node = map.nodes.find((n) => {
      const l = M.linkOf(n);
      return l && l.kind === kind && l.id === id;
    });
    if (node) out.push({ map, nodeId: node.id, own: map.source?.kind === kind && map.source.id === id });
  }
  return out.sort((a, b) => Number(b.own) - Number(a.own) || b.map.updatedAt - a.map.updatedAt);
}

// ---- keeping the words the same on both sides -----------------------------------------------

/** Linked branches renamed between two versions of a map: their task or note takes the new words. */
export function pushTexts(state, before, after, now = Date.now()) {
  if (!before || !after) return state;
  const old = new Map(before.nodes.map((n) => [n.id, n.text]));
  let next = state;
  for (const n of after.nodes) {
    const link = M.linkOf(n);
    if (!link || !old.has(n.id) || old.get(n.id) === n.text) continue;
    if (link.kind === 'task') {
      const t = next.tasks.find((x) => x.id === link.id);
      // a branch shows at most 300 characters of a longer task: never cut the task down to that
      if (t && t.text !== n.text && t.text.length <= 300) next = S.editTask(next, t.id, { text: n.text });
    } else {
      const m = next.memos.find((x) => x.id === link.id);
      if (!m || memoLabel(m) === n.text) continue;
      const oneLine = !m.list && !String(m.text ?? '').trim().includes('\n');
      const change = m.title?.trim() || !oneLine ? { title: n.text } : { text: n.text };
      next = S.patchMemo(next, m.id, change, now);
    }
  }
  return next;
}

/** Branches whose task or note now reads differently take its words. Returns `state` itself if none. */
export function syncTexts(state) {
  if (!state.maps?.length) return state;
  let maps = null;
  state.maps.forEach((map, i) => {
    let nodes = null;
    map.nodes.forEach((n, j) => {
      const link = M.linkOf(n);
      if (!link) return;
      const src = link.kind === 'task' ? state.tasks.find((t) => t.id === link.id) : state.memos.find((m) => m.id === link.id);
      if (!src) return;
      const want = link.kind === 'task' ? M.cleanText(src.text) : memoLabel(src);
      if (!want || want === n.text) return;
      nodes ??= [...map.nodes];
      nodes[j] = { ...n, text: want };
    });
    if (nodes) {
      maps ??= [...state.maps];
      maps[i] = { ...map, nodes };
    }
  });
  return maps ? { ...state, maps } : state;
}
