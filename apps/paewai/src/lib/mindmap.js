// Mind maps: a map is a flat list of nodes { id, parent, text, collapsed?, at? } with one root
// (parent null). Flat, so it syncs and merges like every other item and Claude can return it
// with a simple JSON schema. Siblings are ordered by their place in the list. Everything here is
// pure; mapview.js and outlineview.js draw the result.
//
// A node can stand for a task or a note: its id is then "t~<task id>~xxxx" or "m~<note id>~xxxx"
// (see linkId). The link lives in the id because versions before this one keep a node's id but
// drop any field they do not know when they sync.

import { unknownFields } from './fields.js';

let counter = 0;
const uid = (now = Date.now()) => {
  counter = (counter + 1) % 1296;
  return `n${now.toString(36)}${counter.toString(36).padStart(2, '0')}${Math.random().toString(36).slice(2, 6)}`;
};

export const BRANCH_COLORS = ['#3e7bfa', '#f08c2e', '#1fae6b', '#a259e6', '#e8473c', '#14a3b8', '#d4a106', '#e2569b'];

const clean = (t) => String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
/** A node's text as it is stored: one line, at most 300 characters. */
export const cleanText = clean;

export function newMap(title = 'หัวข้อหลัก', now = Date.now()) {
  const root = { id: uid(now), parent: null, text: clean(title) || 'หัวข้อหลัก' };
  return { id: uid(now + 1), nodes: [root], source: null, createdAt: now, updatedAt: now };
}

export const rootOf = (map) => map.nodes.find((n) => n.parent == null) ?? map.nodes[0];
export const titleOf = (map) => rootOf(map)?.text ?? 'มายด์แมป';
export const childrenOf = (map, id) => map.nodes.filter((n) => n.parent === id);

const NODE_KEYS = new Set(['id', 'parent', 'text', 'collapsed', 'at']);
const MAP_KEYS = new Set(['id', 'nodes', 'source', 'layout', 'createdAt', 'updatedAt']);

/** Checks and repairs a map from storage, a sync file or Claude: one root, no orphans, no loops. */
export function sanitizeMap(raw) {
  if (!raw || !Array.isArray(raw.nodes)) return null;
  const nodes = [];
  const ids = new Set();
  for (const n of raw.nodes.slice(0, 2000)) {
    if (!n || typeof n.text !== 'string') continue;
    const id = typeof n.id === 'string' && n.id && !ids.has(n.id.slice(0, 64)) ? n.id.slice(0, 64) : uid();
    ids.add(id);
    nodes.push({
      ...unknownFields(n, NODE_KEYS),
      id,
      parent: typeof n.parent === 'string' && n.parent ? n.parent : null,
      text: clean(n.text) || '…',
      ...(n.collapsed ? { collapsed: true } : {}),
      ...(Number.isFinite(n.at) && n.at >= 0 ? { at: Math.round(n.at) } : {}), // ms into a recording
    });
  }
  if (!nodes.length) return null;
  let root = nodes.find((n) => n.parent == null) ?? nodes[0];
  root.parent = null;
  // Anything that points nowhere, or at itself through a loop, hangs off the root.
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (const n of nodes) {
    if (n === root) continue;
    if (n.parent == null || !byId.has(n.parent)) {
      n.parent = root.id;
      continue;
    }
    const seen = new Set([n.id]);
    let p = byId.get(n.parent);
    while (p && p !== root) {
      if (seen.has(p.id)) {
        n.parent = root.id;
        break;
      }
      seen.add(p.id);
      p = byId.get(p.parent);
    }
  }
  // Only one root.
  for (const n of nodes) if (n !== root && n.parent == null) n.parent = root.id;
  const when = (v) => (Number.isFinite(v) ? v : Date.now());
  return {
    ...unknownFields(raw, MAP_KEYS),
    id: typeof raw.id === 'string' && raw.id ? raw.id : uid(),
    nodes,
    source: raw.source && typeof raw.source === 'object' && typeof raw.source.id === 'string' ? { kind: String(raw.source.kind ?? ''), id: raw.source.id } : null,
    // 'right': every branch to the right (a logic chart); else both sides. Other names are kept
    // for later versions (drawn both sides here).
    ...(typeof raw.layout === 'string' && /^[a-z][a-z-]{0,23}$/.test(raw.layout) ? { layout: raw.layout } : {}),
    createdAt: when(raw.createdAt),
    updatedAt: when(raw.updatedAt ?? raw.createdAt),
  };
}

// ---------------------------------------------------------------------------
// Editing (each returns a new map)

const touch = (map, nodes, now = Date.now()) => ({ ...map, nodes, updatedAt: now });

export function addChild(map, parentId, text = 'หัวข้อใหม่') {
  const node = { id: uid(), parent: parentId, text: clean(text) || 'หัวข้อใหม่' };
  const nodes = map.nodes.map((n) => (n.id === parentId && n.collapsed ? { ...n, collapsed: false } : n));
  return { map: touch(map, [...nodes, node]), id: node.id };
}

/** A new node right after `id` (or right before it), under the same parent (on the root: a new branch). */
export function addSibling(map, id, text = 'หัวข้อใหม่', { before = false } = {}) {
  const at = map.nodes.find((n) => n.id === id);
  if (!at || at.parent == null) return addChild(map, id, text);
  const node = { id: uid(), parent: at.parent, text: clean(text) || 'หัวข้อใหม่' };
  // Siblings are ordered by their place in the list: put it right after (or before) `at`.
  const nodes = [...map.nodes];
  const index = nodes.indexOf(at);
  nodes.splice(before ? index : index + 1, 0, node);
  return { map: touch(map, nodes), id: node.id };
}

export function renameNode(map, id, text) {
  const t = clean(text);
  if (!t) return map;
  return touch(map, map.nodes.map((n) => (n.id === id ? { ...n, text: t } : n)));
}

export function toggleNode(map, id) {
  return touch(map, map.nodes.map((n) => (n.id === id ? { ...n, collapsed: !n.collapsed } : n)));
}

/** Removes a node and everything under it (never the root). */
export function removeNode(map, id) {
  const node = map.nodes.find((n) => n.id === id);
  if (!node || node.parent == null) return map;
  const gone = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const n of map.nodes) if (!gone.has(n.id) && gone.has(n.parent)) (gone.add(n.id), (grew = true));
  }
  return touch(map, map.nodes.filter((n) => !gone.has(n.id)));
}

/** Moves a node one place up or down among its siblings. */
export function moveNode(map, id, step) {
  const node = map.nodes.find((n) => n.id === id);
  if (!node) return map;
  const sibs = map.nodes.filter((n) => n.parent === node.parent);
  const i = sibs.indexOf(node);
  const j = i + step;
  if (j < 0 || j >= sibs.length) return map;
  const nodes = [...map.nodes];
  const a = nodes.indexOf(sibs[i]);
  const b = nodes.indexOf(sibs[j]);
  [nodes[a], nodes[b]] = [nodes[b], nodes[a]];
  return touch(map, nodes);
}

// ---------------------------------------------------------------------------
// XMind-style editing: several nodes at once, parent topic, drag and drop, outline indenting,
// copy / cut / paste / duplicate, fold everything

const kidsOf = (map) => {
  const kids = new Map();
  for (const n of map.nodes) if (n.parent != null) (kids.get(n.parent) ?? kids.set(n.parent, []).get(n.parent)).push(n);
  return kids;
};

/** `id` and everything under it, parents before children, siblings in order. */
export function subtree(map, id) {
  const start = map.nodes.find((n) => n.id === id);
  if (!start) return [];
  const kids = kidsOf(map);
  const out = [];
  const walk = (n) => {
    out.push(n);
    for (const c of kids.get(n.id) ?? []) walk(c);
  };
  walk(start);
  return out;
}

/** Root first, then each node on the way down to `id`. */
export function pathOf(map, id) {
  const byId = new Map(map.nodes.map((n) => [n.id, n]));
  const out = [];
  for (let n = byId.get(id); n && out.length <= map.nodes.length; n = byId.get(n.parent)) out.unshift(n);
  return out;
}

/** The given ids without those that sit under another given id (moving a parent moves its children). */
export function topLevel(map, ids) {
  const set = new Set(ids);
  const byId = new Map(map.nodes.map((n) => [n.id, n]));
  const under = (n) => {
    for (let p = byId.get(n.parent), i = 0; p && i <= map.nodes.length; p = byId.get(p.parent), i++) if (set.has(p.id)) return true;
    return false;
  };
  return map.nodes.filter((n) => set.has(n.id) && !under(n)).map((n) => n.id);
}

/** Removes several nodes and everything under them (never the root). */
export function removeNodes(map, ids) {
  const gone = new Set();
  for (const id of ids) {
    const n = map.nodes.find((x) => x.id === id);
    if (n && n.parent != null) for (const s of subtree(map, id)) gone.add(s.id);
  }
  return gone.size ? touch(map, map.nodes.filter((n) => !gone.has(n.id))) : map;
}

/**
 * "Insert parent topic" (Ctrl+Enter): a new node takes the place of the given siblings and holds
 * them. Nodes with another parent than the first one are left where they are.
 */
export function addParent(map, ids, text = 'หัวข้อใหม่') {
  const list = topLevel(map, Array.isArray(ids) ? ids : [ids]);
  const first = map.nodes.find((n) => n.id === list[0]);
  if (!first || first.parent == null) return { map, id: null };
  const wrap = new Set(list.filter((id) => map.nodes.find((n) => n.id === id)?.parent === first.parent));
  const node = { id: uid(), parent: first.parent, text: clean(text) || 'หัวข้อใหม่' };
  const nodes = [];
  for (const n of map.nodes) {
    if (n === first) nodes.push(node);
    nodes.push(wrap.has(n.id) ? { ...n, parent: node.id } : n);
  }
  return { map: touch(map, nodes), id: node.id };
}

/**
 * Drag and drop: moves the nodes (with everything under them) onto `targetId`.
 * where: 'child' (last child of the target), 'before' or 'after' (a sibling of the target).
 * Nothing happens when the target is one of the moved nodes or under them.
 */
export function moveNodes(map, ids, targetId, where = 'child') {
  const target = map.nodes.find((n) => n.id === targetId);
  if (!target) return map;
  const moving = topLevel(map, ids).filter((id) => map.nodes.find((n) => n.id === id)?.parent != null);
  if (!moving.length) return map;
  const inside = new Set(moving.flatMap((id) => subtree(map, id).map((n) => n.id)));
  if (inside.has(targetId)) return map;
  const place = target.parent == null ? 'child' : where;
  const parent = place === 'child' ? targetId : target.parent;
  const set = new Set(moving);
  const moved = map.nodes.filter((n) => set.has(n.id)).map((n) => ({ ...n, parent }));
  const rest = map.nodes.filter((n) => !set.has(n.id)).map((n) => (n.id === targetId && place === 'child' && n.collapsed ? { ...n, collapsed: false } : n));
  let at = rest.length;
  if (place === 'before') at = rest.findIndex((n) => n.id === targetId);
  if (place === 'after') at = rest.findIndex((n) => n.id === targetId) + 1;
  const nodes = [...rest.slice(0, at), ...moved, ...rest.slice(at)];
  return shape(nodes) === shape(map.nodes) ? map : touch(map, nodes);
}

/** Who hangs under whom, in order, and what is folded: equal when a move changed nothing. */
function shape(nodes) {
  return nodes.map((n) => `${n.parent}>${n.id}${n.collapsed ? '-' : ''}`).sort((a, b) => (a.split('>')[0] < b.split('>')[0] ? -1 : a.split('>')[0] > b.split('>')[0] ? 1 : 0)).join('|');
}

/** Outline Tab: the node becomes the last child of the sibling above it. */
export function indent(map, id) {
  const node = map.nodes.find((n) => n.id === id);
  if (!node || node.parent == null) return map;
  const sibs = map.nodes.filter((n) => n.parent === node.parent);
  const prev = sibs[sibs.indexOf(node) - 1];
  return prev ? moveNodes(map, [id], prev.id, 'child') : map;
}

/** Outline Shift+Tab: the node moves out to sit right after its parent. */
export function outdent(map, id) {
  const node = map.nodes.find((n) => n.id === id);
  const parent = node && map.nodes.find((n) => n.id === node.parent);
  if (!parent || parent.parent == null) return map;
  return moveNodes(map, [id], parent.id, 'after');
}

/** What copy and cut hold: the chosen branches with everything under them. */
export function copyBranches(map, ids) {
  const tops = topLevel(map, ids).filter((id) => map.nodes.some((n) => n.id === id));
  const nodes = [];
  for (const id of tops) for (const n of subtree(map, id)) nodes.push(n.id === id ? { ...n, parent: null } : { ...n });
  return { tops, nodes };
}

/** The copied branches as an outline (for other apps and the clipboard). */
export function clipOutline(clip) {
  const kids = new Map();
  for (const n of clip.nodes) if (n.parent != null) (kids.get(n.parent) ?? kids.set(n.parent, []).get(n.parent)).push(n);
  const lines = [];
  const walk = (n, depth) => {
    lines.push(`${'  '.repeat(depth)}- ${n.text}`);
    for (const c of kids.get(n.id) ?? []) walk(c, depth + 1);
  };
  for (const n of clip.nodes) if (n.parent == null) walk(n, 0);
  return lines.join('\n');
}

/**
 * Pastes copied branches under `parentId` (as its last children, or right after the sibling
 * `after`). New ids, except with `keepIds` (cut and paste) for ids the map does not have yet.
 * A copy of a linked node stays linked to the same task or note.
 */
export function pasteBranches(map, parentId, clip, { after = null, keepIds = false } = {}) {
  if (!clip?.nodes?.length || !map.nodes.some((n) => n.id === parentId)) return { map, ids: [] };
  const taken = new Set(map.nodes.map((n) => n.id));
  const rename = new Map();
  for (const n of clip.nodes) {
    let id = keepIds && !taken.has(n.id) ? n.id : null;
    if (!id) {
      const link = linkOf(n);
      id = (link && linkId(link.kind, link.id, taken)) || uid();
    }
    taken.add(id);
    rename.set(n.id, id);
  }
  const fresh = clip.nodes.map((n) => ({ ...n, id: rename.get(n.id), parent: n.parent == null ? parentId : rename.get(n.parent) ?? parentId }));
  const nodes = map.nodes.map((n) => (n.id === parentId && n.collapsed ? { ...n, collapsed: false } : n));
  const at = after ? nodes.findIndex((n) => n.id === after) : -1;
  if (at >= 0) nodes.splice(at + 1, 0, ...fresh);
  else nodes.push(...fresh);
  return { map: touch(map, nodes), ids: clip.nodes.filter((n) => n.parent == null).map((n) => rename.get(n.id)) };
}

/** Ctrl+D: a copy of each branch right after it. */
export function duplicate(map, ids) {
  let out = map;
  const made = [];
  for (const id of topLevel(map, ids)) {
    const node = out.nodes.find((n) => n.id === id);
    if (!node || node.parent == null) continue;
    const res = pasteBranches(out, node.parent, copyBranches(out, [id]), { after: subtree(out, id).at(-1).id });
    out = res.map;
    made.push(...res.ids);
  }
  return { map: out, ids: made };
}

/** Folds every branch that has children (the main topic stays open), or opens everything. */
export function setAllCollapsed(map, collapsed) {
  const kids = kidsOf(map);
  let changed = false;
  const nodes = map.nodes.map((n) => {
    const want = collapsed && n.parent != null && kids.has(n.id);
    if (!!n.collapsed === want) return n;
    changed = true;
    if (want) return { ...n, collapsed: true };
    const { collapsed: _, ...rest } = n;
    return rest;
  });
  return changed ? touch(map, nodes) : map;
}

/** The rows of the outline view: [{ node, depth, kids }], skipping what is folded away. */
export function flatten(map) {
  const kids = kidsOf(map);
  const root = rootOf(map);
  const rows = [];
  const walk = (n, depth) => {
    const list = kids.get(n.id) ?? [];
    rows.push({ node: n, depth, kids: list.length });
    if (!n.collapsed) for (const c of list) walk(c, depth + 1);
  };
  if (root) walk(root, 0);
  return rows;
}

/**
 * Adds an outline's branches under `parentId`, joining branches that are already there with the
 * same words (so an AI answer that repeats the branch only adds what is new).
 * `branch` is a map (from fromOutline): its root stands for the node it goes under.
 */
export function graft(map, parentId, branch) {
  if (!map.nodes.some((n) => n.id === parentId)) return { map, ids: [] };
  const key = (t) => clean(t).toLowerCase();
  const nodes = [...map.nodes];
  const added = [];
  const kidsIn = (id) => nodes.filter((n) => n.parent === id);
  const bKids = kidsOf(branch);
  const walk = (from, to) => {
    for (const c of bKids.get(from) ?? []) {
      const have = kidsIn(to).find((n) => key(n.text) === key(c.text));
      if (have) walk(c.id, have.id);
      else {
        const node = { id: uid(), parent: to, text: clean(c.text) || '…', ...(Number.isFinite(c.at) ? { at: c.at } : {}) };
        nodes.push(node);
        added.push(node.id);
        walk(c.id, node.id);
      }
    }
  };
  walk(rootOf(branch).id, parentId);
  if (!added.length) return { map, ids: [] };
  const opened = nodes.map((n) => (n.id === parentId && n.collapsed ? { ...n, collapsed: false } : n));
  return { map: touch(map, opened), ids: added };
}

// ---------------------------------------------------------------------------
// Links to tasks and notes, kept in the node id ("t~<task id>~xxxx", "m~<note id>~xxxx")

const KIND_CODE = { task: 't', memo: 'm' };
const CODE_KIND = { t: 'task', m: 'memo' };
const LINK_RE = /^([tm])~(.+)~([a-z0-9]{4})$/;

/** A node id that links to a task or a note, not in `taken`; null when the id would be too long. */
export function linkId(kind, id, taken = new Set()) {
  const code = KIND_CODE[kind];
  if (!code || typeof id !== 'string' || !id || id.length > 56) return null;
  for (let i = 0; i < 20; i++) {
    const tail = Math.random().toString(36).slice(2, 6).padEnd(4, '0');
    const out = `${code}~${id}~${tail}`;
    if (!taken.has(out)) return out;
  }
  return null;
}

/** { kind: 'task' | 'memo', id } for a linked node (or a node id), else null. */
export function linkOf(node) {
  const m = LINK_RE.exec(typeof node === 'string' ? node : node?.id ?? '');
  return m ? { kind: CODE_KIND[m[1]], id: m[2] } : null;
}

/** Gives nodes new ids (and their children the new parent ids). `mapping`: Map old → new. */
export function renameIds(map, mapping) {
  if (!mapping.size) return map;
  const nodes = map.nodes.map((n) => {
    const id = mapping.get(n.id) ?? n.id;
    const parent = n.parent != null ? mapping.get(n.parent) ?? n.parent : null;
    return id === n.id && parent === n.parent ? n : { ...n, id, parent };
  });
  return touch(map, nodes);
}

/** Links a node to a task or a note (kind null: unlinks it). → { map, id } with the node's new id. */
export function setLink(map, nodeId, kind, id) {
  const node = map.nodes.find((n) => n.id === nodeId);
  if (!node) return { map, id: nodeId };
  const taken = new Set(map.nodes.map((n) => n.id));
  const next = kind ? linkId(kind, id, taken) : uid();
  if (!next) return { map, id: nodeId };
  return { map: renameIds(map, new Map([[nodeId, next]])), id: next };
}

/**
 * When a map is rebuilt from an outline (pasted, or grown by an AI), its nodes get new ids. This
 * gives them back the ids of the old nodes with the same words, so links to tasks and notes (and
 * what is selected) survive. The main topic keeps the old main topic's id.
 */
export function adoptIds(fresh, old) {
  const free = new Map();
  const oldRoot = rootOf(old);
  for (const n of old.nodes) {
    if (n === oldRoot) continue;
    const k = clean(n.text).toLowerCase();
    (free.get(k) ?? free.set(k, []).get(k)).push(n.id);
  }
  const mapping = new Map();
  const freshRoot = rootOf(fresh);
  const taken = new Set(fresh.nodes.map((n) => n.id));
  const give = (n, id) => {
    if (taken.has(id) && id !== n.id) return;
    mapping.set(n.id, id);
    taken.add(id);
  };
  if (freshRoot && oldRoot) give(freshRoot, oldRoot.id);
  for (const n of fresh.nodes) {
    if (n === freshRoot) continue;
    const ids = free.get(clean(n.text).toLowerCase());
    const id = ids?.shift();
    if (id) give(n, id);
  }
  return renameIds(fresh, mapping);
}

// ---------------------------------------------------------------------------
// Outline text <-> map ("# หัวข้อ\n- กิ่ง\n  - ย่อย"), for pasting Claude's answer or a note

/** Builds a map from a markdown-ish outline: headings, bullets, numbers and indentation. */
export function fromOutline(text, fallbackTitle = 'มายด์แมป', now = Date.now()) {
  const rows = [];
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    if (!raw.trim() || /^\s*[-*_=]{3,}\s*$/.test(raw)) continue;
    const expanded = raw.replace(/\t/g, '    ');
    const heading = /^\s*(#{1,6})\s+(.*)$/.exec(expanded);
    const bullet = /^(\s*)(?:[-*+•▪◦]|\d{1,3}[.)])\s+(.*)$/.exec(expanded);
    let level;
    let body;
    if (heading) {
      level = heading[1].length - 1; // # = 0 (root), ## = 1 …
      body = heading[2];
    } else if (bullet) {
      level = 100 + Math.floor(bullet[1].length / 2); // bullets sit under the latest heading
      body = bullet[2];
    } else {
      level = 100 + Math.floor((/^\s*/.exec(expanded)[0].length) / 2);
      body = expanded;
    }
    const t = clean(body.replace(/\*\*(.+?)\*\*|__(.+?)__/g, '$1$2').replace(/^\[[ xX]?\]\s*/, '').replace(/[:：]$/, ''));
    if (t) rows.push({ level, heading: !!heading, text: t });
  }
  if (!rows.length) return newMap(fallbackTitle, now);
  // Bullets count from the heading above them.
  let headingLevel = -1;
  for (const r of rows) {
    if (r.heading) headingLevel = r.level;
    else r.level = headingLevel + 1 + (r.level - 100);
  }
  const top = Math.min(...rows.map((r) => r.level));
  const tops = rows.filter((r) => r.level === top);
  const map = newMap(tops.length === 1 && rows[0].level === top ? rows[0].text : fallbackTitle, now);
  const root = map.nodes[0];
  const stack = [{ level: tops.length === 1 && rows[0].level === top ? top : top - 1, id: root.id }];
  rows.forEach((r, i) => {
    if (i === 0 && tops.length === 1 && r.level === top) return; // it is the root
    while (stack.length > 1 && stack.at(-1).level >= r.level) stack.pop();
    const node = { id: uid(now + i + 2), parent: stack.at(-1).id, text: r.text };
    map.nodes.push(node);
    stack.push({ level: r.level, id: node.id });
  });
  return map;
}

/** The map as a markdown outline (root as a heading, branches as nested bullets). */
export function toOutline(map) {
  const root = rootOf(map);
  const lines = [`# ${root.text}`];
  const walk = (id, depth) => {
    for (const c of childrenOf(map, id)) {
      lines.push(`${'  '.repeat(depth)}- ${c.text}`);
      walk(c.id, depth + 1);
    }
  };
  walk(root.id, 0);
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Layout: root in the middle, branches balanced left and right, each side a tidy tree.

const segmenter = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter('th', { granularity: 'word' }) : null;

/** Wraps text into lines no wider than `max`, breaking between Thai words (or anywhere for long words). */
export function wrapText(text, max, measure) {
  const raw = segmenter ? [...segmenter.segment(text)].map((s) => s.segment) : text.split(/(\s+)/);
  // "15–17", "20%", "ธ.ค.", "3×3", "14:00" stay on one line
  const pieces = [];
  for (const p of raw) {
    const prev = pieces.at(-1);
    const glue = prev !== undefined && !/\s$/.test(prev) && !/^\s/.test(p) && (/^[–\-.,:;%)\]×/]/.test(p) || /[–\-(\[×/.:]$/.test(prev) || (/^\d/.test(p) && /\d$/.test(prev)));
    if (glue) pieces[pieces.length - 1] = prev + p;
    else pieces.push(p);
  }
  const lines = [];
  let line = '';
  for (const piece of pieces) {
    const next = line + piece;
    if (!line || measure(next) <= max) {
      line = next;
      continue;
    }
    // a pause near the end of the line is a better place to break than between two words
    const sp = line.lastIndexOf(' ');
    if (sp > 0 && sp >= line.length * 0.55 && measure(line.slice(sp + 1) + piece) <= max) {
      lines.push(line.slice(0, sp).trimEnd());
      line = line.slice(sp + 1) + piece;
      continue;
    }
    lines.push(line.trimEnd());
    line = piece.trimStart();
    // A single piece wider than the line: cut it by characters.
    while (measure(line) > max && line.length > 1) {
      let cut = line.length - 1;
      while (cut > 1 && measure(line.slice(0, cut)) > max) cut--;
      lines.push(line.slice(0, cut));
      line = line.slice(cut);
    }
  }
  if (line.trim()) lines.push(line.trimEnd());
  return lines.length ? lines : [''];
}

export const STYLE = [
  { size: 22, weight: 700, line: 30, padX: 26, padY: 16, max: 280 }, // root
  { size: 17, weight: 600, line: 25, padX: 18, padY: 11, max: 240 }, // main branches
  { size: 15.5, weight: 500, line: 22, padX: 10, padY: 7, max: 220 }, // the rest
];
export const styleAt = (depth) => STYLE[Math.min(depth, 2)];
/** The small line under a node's text (a task's day and time). */
export const SUB = { size: 12.5, weight: 600, line: 18 };

/**
 * Positions every visible node. `measure(text, style)` returns the text width in px.
 * Returns { nodes: [{ id, text, lines, x, y, w, h, depth, side, color, parent, hidden }], edges, bounds }
 * where x/y is the centre of the node.
 */
export function layoutMap(map, measure, { gapX = 56, gapY = 14, decor = null } = {}) {
  const root = rootOf(map);
  const kids = new Map();
  for (const n of map.nodes) if (n.parent != null) (kids.get(n.parent) ?? kids.set(n.parent, []).get(n.parent)).push(n);
  const out = new Map();

  // decor(node) → { lead, sub }: room for an icon before the text (px) and a small line under it
  const box = (node, depth) => {
    const st = styleAt(depth);
    const d = decor?.(node) ?? null;
    const lead = d?.lead ?? 0;
    const sub = d?.sub ?? '';
    const lines = wrapText(node.text, st.max - lead, (t) => measure(t, st));
    const textW = Math.max(...lines.map((l) => measure(l, st)), 24);
    const subW = sub ? measure(sub, SUB) : 0;
    const w = Math.ceil(Math.max(textW, subW) + lead + st.padX * 2);
    const h = Math.ceil(lines.length * st.line + st.padY * 2 + (sub ? SUB.line : 0));
    return { lines, w, h, lead, sub };
  };

  // Subtree heights, skipping what is folded away.
  const shown = (n) => (n.collapsed ? [] : kids.get(n.id) ?? []);
  const sizes = new Map();
  const measureTree = (n, depth) => {
    const b = box(n, depth);
    const children = shown(n);
    let span = 0;
    for (const c of children) span += measureTree(c, depth + 1);
    span += Math.max(0, children.length - 1) * gapY;
    const total = Math.max(b.h, span);
    sizes.set(n.id, { ...b, span, total });
    return total;
  };
  measureTree(root, 0);

  // Split the main branches: the first ones go right until it holds about half.
  const branches = shown(root);
  const sum = branches.reduce((s, b) => s + sizes.get(b.id).total, 0);
  let acc = 0;
  const right = [];
  const left = [];
  for (const b of branches) {
    if (right.length && acc + sizes.get(b.id).total / 2 > sum / 2 && branches.length > 2) left.push(b);
    else {
      right.push(b);
      acc += sizes.get(b.id).total;
    }
  }
  if (!left.length && right.length > 3) left.push(...right.splice(Math.ceil(right.length / 2)));
  if (map.layout === 'right') right.push(...left.splice(0));

  const rs = sizes.get(root.id);
  out.set(root.id, { id: root.id, text: root.text, lines: rs.lines, lead: rs.lead, sub: rs.sub, x: 0, y: 0, w: rs.w, h: rs.h, depth: 0, side: 0, color: '', parent: null, folded: !!root.collapsed && (kids.get(root.id)?.length ?? 0) });

  const place = (n, depth, side, color, parentNode, top) => {
    const s = sizes.get(n.id);
    const y = top + s.total / 2;
    const x = parentNode.x + side * (parentNode.w / 2 + gapX + s.w / 2);
    const node = { id: n.id, text: n.text, lines: s.lines, lead: s.lead, sub: s.sub, x, y, w: s.w, h: s.h, depth, side, color, parent: parentNode.id, folded: n.collapsed ? (kids.get(n.id)?.length ?? 0) : 0 };
    out.set(n.id, node);
    let t = y - s.span / 2;
    for (const c of shown(n)) {
      const cs = sizes.get(c.id);
      place(c, depth + 1, side, color, node, t);
      t += cs.total + gapY;
    }
  };
  const column = (list, side, offset) => {
    const height = list.reduce((s, b) => s + sizes.get(b.id).total, 0) + Math.max(0, list.length - 1) * gapY * 2;
    let t = -height / 2;
    for (const b of list) {
      const color = BRANCH_COLORS[(branches.indexOf(b) + offset) % BRANCH_COLORS.length];
      place(b, 1, side, color, out.get(root.id), t);
      t += sizes.get(b.id).total + gapY * 2;
    }
  };
  column(right, 1, 0);
  column(left, -1, 0);

  const nodes = [...out.values()];
  const edges = nodes.filter((n) => n.parent != null).map((n) => ({ from: n.parent, to: n.id, side: n.side, color: n.color, depth: n.depth }));
  const bounds = nodes.reduce(
    (b, n) => ({ minX: Math.min(b.minX, n.x - n.w / 2), maxX: Math.max(b.maxX, n.x + n.w / 2), minY: Math.min(b.minY, n.y - n.h / 2), maxY: Math.max(b.maxY, n.y + n.h / 2) }),
    { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity },
  );
  return { nodes, edges, bounds, byId: out };
}

/** SVG path for an edge: a smooth S-curve from the parent's side to the child's side. */
export function edgePath(from, to) {
  const side = to.side || 1;
  const x1 = from.x + side * (from.w / 2);
  const y1 = from.y;
  const x2 = to.x - side * (to.w / 2);
  const y2 = to.depth >= 2 ? to.y + to.h / 2 - 3 : to.y;
  const mid = (x1 + x2) / 2;
  return `M${x1.toFixed(1)} ${y1.toFixed(1)}C${mid.toFixed(1)} ${y1.toFixed(1)} ${mid.toFixed(1)} ${y2.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`;
}

/** Text for search and for asking Claude about a map. */
export const mapText = (map) => map.nodes.map((n) => n.text).join(' · ');
