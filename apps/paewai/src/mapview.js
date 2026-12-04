// The mind map canvas: draws a map (lib/mindmap.js) as SVG, pans and pinch-zooms like a photo,
// selects and edits nodes in place, and exports a PNG. It knows nothing about the rest of the app:
// changes go out through onChange(map, label), and what needs the app (undo, copy and paste, a
// branch's task or note, the branch menu) through onCommand(name, id) and onMenu(id, point).
//
// Like XMind: Tab adds a subtopic, Enter a topic after (Shift+Enter before), Ctrl+Enter a parent,
// Alt+↑/↓ reorders, Ctrl+Z / Ctrl+Y (Ctrl+Shift+Z) undo and redo, Ctrl+C / X / V / D copy, cut,
// paste and duplicate, Ctrl+A selects everything, * opens and / folds every branch. Drag a topic
// onto another (with a mouse or pen straight away, with a finger after holding it) to move it.
// Ctrl- or Shift-click, or the เลือก mode on a touch screen, picks several topics at once.

import * as M from './lib/mindmap.js';
import { calm, settleMs, spring } from './motion.js';

const NS = 'http://www.w3.org/2000/svg';
const FONT = (st) => `${st.weight} ${st.size}px Sarabun, system-ui, sans-serif`;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const HOLD_MS = 450;
// Motion (Apple-like springs): the layout glides after an edit, new topics grow out of their parent,
// folded ones go back into it, and พอดี zooms smoothly. Only drawn positions move; this.layout is
// final at once, so taps, keys and undo never wait for an animation.
const GLIDE = [0.42, 0.86]; // response, damping
const GLIDE_S = settleMs(...GLIDE) / 1000;
const lerp = (a, b, e) => a + (b - a) * e;

let measureCtx = null;
export function measure(text, st) {
  measureCtx ??= document.createElement('canvas').getContext('2d');
  measureCtx.font = FONT(st);
  return measureCtx.measureText(text).width;
}

/** Where a node's icon, text and small line go inside its box. */
function placeText(n) {
  const st = M.styleAt(n.depth);
  const lead = n.lead ?? 0;
  if (n.depth < 2) return { tx: st.padX + lead + (n.w - st.padX * 2 - lead) / 2, anchor: 'middle', gx: st.padX, st };
  if (n.side < 0) return { tx: n.w - st.padX, anchor: 'end', gx: st.padX, st };
  return { tx: st.padX + lead, anchor: 'start', gx: st.padX, st };
}

/** The little icon before a linked branch's text: a box to tick for a task, a page for a note. */
function glyph(mark, gx, gy) {
  const hit = `<rect class="mm-hit" x="-7" y="-15" width="30" height="30"/>`;
  if (mark === 'task' || mark === 'done')
    return `<g class="mm-glyph mm-check" transform="translate(${gx} ${gy})">${hit}<rect class="mm-box2" x="0" y="-8" width="16" height="16" rx="4.5"/>${mark === 'done' ? '<path class="mm-tick" d="M3.6 .2l3 3 5.8-6.4"/>' : ''}</g>`;
  if (mark === 'memo')
    return `<g class="mm-glyph mm-open" transform="translate(${gx} ${gy})">${hit}<path class="mm-page" d="M2 -8h8l4 4v12H2z"/><path class="mm-page" d="M5 -1h6M5 3h4"/></g>`;
  return `<g class="mm-glyph mm-open mm-gone" transform="translate(${gx} ${gy})">${hit}<circle class="mm-page" cx="8" cy="0" r="7"/><path class="mm-page" d="M8 -3.5v4M8 3.6v.4"/></g>`;
}

export class MapView {
  constructor(host, { onChange = () => {}, onSelect = () => {}, onCommand = () => {}, onMenu = null, decor = null, editable = true } = {}) {
    Object.assign(this, { host, onChange, onSelect, onCommand, onMenu, decor, editable });
    this.k = 1;
    this.tx = 0;
    this.ty = 0;
    this.selected = null;
    this.picked = new Set(); // several topics at once (the selected one is among them)
    this.multi = false; // เลือก mode: a tap adds or removes a topic
    this.svg = document.createElementNS(NS, 'svg');
    this.svg.classList.add('mm');
    this.svg.setAttribute('role', 'img');
    this.world = document.createElementNS(NS, 'g');
    this.svg.append(this.world);
    host.append(this.svg);
    this.pointers = new Map();
    this.shown = new Map(); // id → where a topic is drawn while the layout glides
    this.glide = 0;
    this.viewGlide = 0;
    this.bind();
    this.ro = new ResizeObserver(() => this.applyTransform());
    this.ro.observe(host);
    // Measure with the real font once it has loaded.
    document.fonts?.ready.then(() => this.map && this.render());
  }

  set(map, { fit = false } = {}) {
    const first = !this.map;
    this.map = map;
    const has = new Set(map.nodes.map((n) => n.id));
    if (this.selected && !has.has(this.selected)) this.selected = null;
    for (const id of this.picked) if (!has.has(id)) this.picked.delete(id);
    this.render();
    if (first || fit) this.fit(32, { readable: true });
  }

  /** The chosen topics in map order (several when picked, else the selected one). */
  selection() {
    if (!this.map) return [];
    if (this.picked.size) return this.map.nodes.filter((n) => this.picked.has(n.id)).map((n) => n.id);
    return this.selected ? [this.selected] : [];
  }

  render() {
    if (!this.map) return;
    const prev = this.layout;
    const prevMarks = this.marks;
    const marks = new Map();
    const decor = this.decor
      ? (node) => {
          const d = this.decor(node);
          if (d) marks.set(node.id, d);
          return d;
        }
      : null;
    this.layout = M.layoutMap(this.map, measure, { decor });
    this.marks = marks;
    const L = this.layout;
    const parts = [];
    for (const e of L.edges) {
      const a = L.byId.get(e.from);
      const b = L.byId.get(e.to);
      parts.push(`<path class="mm-edge" data-from="${esc(a.id)}" data-to="${esc(b.id)}" d="${M.edgePath(a, b)}" stroke="${b.color}" stroke-width="${b.depth === 1 ? 3 : b.depth === 2 ? 2.2 : 1.6}"/>`);
    }
    for (const n of L.nodes) {
      const d = marks.get(n.id);
      const { tx, anchor, gx, st } = placeText(n);
      const x = n.x - n.w / 2;
      const y = n.y - n.h / 2;
      const on = n.id === this.selected || this.picked.has(n.id);
      const ticked = d?.mark === 'done' && prevMarks?.get(n.id)?.mark === 'task';
      const cls = `mm-node d${Math.min(n.depth, 2)}${on ? ' sel' : ''}${d?.mark === 'done' ? ' done' : ''}${d?.mark === 'missing' ? ' gone' : ''}${ticked ? ' ticked' : ''}`;
      const style = n.color ? ` style="--c:${n.color}"` : '';
      const lines = n.lines
        .map((l, i) => `<tspan x="${tx.toFixed(1)}" y="${(st.padY + st.line * i + st.line * 0.72).toFixed(1)}">${esc(l)}</tspan>`)
        .join('');
      const sub = n.sub
        ? `<text class="mm-sub${d?.late ? ' late' : ''}" text-anchor="${anchor}" x="${tx.toFixed(1)}" y="${(st.padY + st.line * n.lines.length + M.SUB.line * 0.62).toFixed(1)}" font-size="${M.SUB.size}" font-weight="${M.SUB.weight}">${esc(n.sub)}</text>`
        : '';
      const icon = d?.mark ? glyph(d.mark, gx, st.padY + st.line / 2) : '';
      const fold = n.folded
        ? `<g class="mm-fold" transform="translate(${n.side < 0 ? -2 : n.w + 2} ${n.h / 2})"><circle r="11"/><text text-anchor="middle" y="4.5">${n.folded}</text></g>`
        : '';
      const under = n.depth >= 2 ? `<line class="mm-under" x1="0" x2="${n.w}" y1="${n.h - 3}" y2="${n.h - 3}"/>` : '';
      parts.push(
        `<g class="${cls}" data-id="${esc(n.id)}" transform="translate(${x.toFixed(1)} ${y.toFixed(1)})"${style}><rect class="mm-box" width="${n.w}" height="${n.h}" rx="${n.depth === 0 ? (n.h / 2 > 30 ? 22 : n.h / 2) : n.depth === 1 ? 14 : 9}"/>${under}${icon}<text class="mm-text" text-anchor="${anchor}" font-size="${st.size}" font-weight="${st.weight}">${lines}</text>${sub}${fold}</g>`,
      );
    }
    // topics that went away (deleted, folded) leave from where they are drawn
    const leaving = [];
    if (prev && !calm()) {
      for (const g of this.world.querySelectorAll(':scope > .mm-node, :scope > .mm-edge')) {
        const id = g.dataset.id ?? g.dataset.to;
        if (id && !L.byId.has(id) && prev.byId.has(id)) leaving.push(g);
      }
    }
    this.world.innerHTML = parts.join('');
    for (const g of leaving) {
      g.classList.add('mm-leaving');
      g.classList.remove('sel');
    }
    this.world.prepend(...leaving);
    this.svg.setAttribute('aria-label', `มายด์แมป ${M.titleOf(this.map)}`);
    this.applyTransform();
    if (prev && !calm()) this.glideFrom(prev);
    else this.shown.clear();
  }

  /**
   * Draws the topics where they were (prev layout, or mid-glide) and springs them to the new layout;
   * the lines follow. New topics grow out of their parent, leaving ones shrink into their nearest
   * remaining ancestor.
   */
  glideFrom(prev) {
    cancelAnimationFrame(this.glide);
    const L = this.layout;
    const items = [];
    const byId = new Map();
    let moves = false;
    const at = (id, layout) => this.shown.get(id) ?? (layout.byId.has(id) ? { x: layout.byId.get(id).x, y: layout.byId.get(id).y, s: 1, o: 1 } : null);
    for (const g of this.world.querySelectorAll(':scope > .mm-node')) {
      const id = g.dataset.id;
      const leaving = g.classList.contains('mm-leaving');
      const n = leaving ? prev.byId.get(id) : L.byId.get(id);
      if (!n) continue;
      let from;
      let to = { x: n.x, y: n.y, s: 1, o: 1 };
      if (leaving) {
        from = at(id, prev);
        let up = n.parent;
        while (up != null && !L.byId.has(up)) up = prev.byId.get(up)?.parent;
        const home = up != null ? L.byId.get(up) : null;
        to = home ? { x: home.x, y: home.y, s: 0.3, o: 0 } : { ...from, s: 0.8, o: 0 };
      } else {
        from = at(id, prev);
        if (!from) {
          const up = n.parent != null ? (at(n.parent, prev) ?? at(n.parent, L)) : null;
          from = up ? { x: up.x, y: up.y, s: 0.3, o: 0 } : { x: n.x, y: n.y, s: 0.9, o: 0 };
        }
      }
      if (Math.abs(from.x - to.x) + Math.abs(from.y - to.y) > 0.5 || from.s !== to.s || from.o !== to.o) moves = true;
      const it = { g, n, from, to, cur: { ...from } };
      items.push(it);
      if (!leaving || !byId.has(id)) byId.set(id, it);
    }
    const leavingIds = new Set(items.filter((it) => it.g.classList.contains('mm-leaving')).map((it) => it.n.id));
    if (!moves) {
      for (const it of items) if (leavingIds.has(it.n.id)) it.g.remove();
      this.world.querySelectorAll('.mm-leaving').forEach((e) => e.remove());
      this.shown.clear();
      return;
    }
    const edges = [...this.world.querySelectorAll('.mm-edge')].map((el) => ({ el, a: byId.get(el.dataset.from), b: byId.get(el.dataset.to) })).filter((e) => e.a && e.b);
    const drawn = (it) => ({ ...it.n, x: it.cur.x, y: it.cur.y, w: it.n.w * it.cur.s, h: it.n.h * it.cur.s });
    const paint = (e) => {
      for (const it of items) {
        const c = it.cur;
        c.x = lerp(it.from.x, it.to.x, e);
        c.y = lerp(it.from.y, it.to.y, e);
        c.s = lerp(it.from.s, it.to.s, e);
        c.o = Math.min(1, Math.max(0, lerp(it.from.o, it.to.o, Math.min(1, e * 1.4))));
        it.g.setAttribute('transform', `translate(${(c.x - (it.n.w * c.s) / 2).toFixed(1)} ${(c.y - (it.n.h * c.s) / 2).toFixed(1)})${c.s !== 1 ? ` scale(${c.s.toFixed(3)})` : ''}`);
        it.g.style.opacity = c.o < 1 ? c.o.toFixed(3) : '';
        if (!it.g.classList.contains('mm-leaving')) this.shown.set(it.n.id, { x: c.x, y: c.y, s: c.s, o: c.o });
      }
      for (const ed of edges) {
        ed.el.setAttribute('d', M.edgePath(drawn(ed.a), drawn(ed.b)));
        ed.el.style.opacity = ed.b.cur.o < 1 ? (ed.b.cur.o * 0.85).toFixed(3) : '';
      }
    };
    const start = performance.now();
    paint(0); // before the first frame shows: no jump
    const step = (now) => {
      const t = (now - start) / 1000;
      if (t >= GLIDE_S) {
        paint(1);
        this.world.querySelectorAll('.mm-leaving').forEach((e) => e.remove());
        this.shown.clear();
        this.glide = 0;
        return;
      }
      paint(spring(t, ...GLIDE));
      this.glide = requestAnimationFrame(step);
    };
    this.glide = requestAnimationFrame(step);
  }

  /** Springs the view (zoom and position) to k, tx, ty. */
  glideView(k, tx, ty) {
    this.stopView();
    if (calm()) {
      Object.assign(this, { k, tx, ty });
      this.applyTransform();
      return;
    }
    const from = { k: this.k, tx: this.tx, ty: this.ty };
    const start = performance.now();
    const step = (now) => {
      const t = (now - start) / 1000;
      const e = t >= GLIDE_S ? 1 : spring(t, ...GLIDE);
      this.k = from.k * Math.pow(k / from.k, e);
      this.tx = lerp(from.tx, tx, e);
      this.ty = lerp(from.ty, ty, e);
      this.applyTransform();
      this.viewGlide = t >= GLIDE_S ? 0 : requestAnimationFrame(step);
    };
    this.viewGlide = requestAnimationFrame(step);
  }

  /** A pan, a pinch or a wheel takes over from a view glide where it is. */
  stopView() {
    cancelAnimationFrame(this.viewGlide);
    this.viewGlide = 0;
  }

  applyTransform() {
    this.world.setAttribute('transform', `translate(${this.tx.toFixed(1)} ${this.ty.toFixed(1)}) scale(${this.k.toFixed(4)})`);
  }

  /**
   * Whole map in view, centred. With `readable`, a map too big for the screen (a phone) opens at
   * a size you can read instead, centred on the main topic; the พอดี button shows all of it.
   */
  fit(pad = 32, { readable = false, smooth = false } = {}) {
    if (!this.layout) return;
    const { minX, maxX, minY, maxY } = this.layout.bounds;
    const r = this.host.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const k = Math.min((r.width - pad * 2) / (maxX - minX || 1), (r.height - pad * 2) / (maxY - minY || 1), 1.4);
    let to;
    if (readable && k < 0.62) to = { k: 0.8, tx: r.width / 2, ty: r.height / 2 };
    else {
      const kk = Math.max(0.15, k);
      to = { k: kk, tx: r.width / 2 - ((minX + maxX) / 2) * kk, ty: r.height / 2 - ((minY + maxY) / 2) * kk };
    }
    if (smooth) return this.glideView(to.k, to.tx, to.ty);
    this.stopView();
    Object.assign(this, to);
    this.applyTransform();
  }

  zoomBy(f, cx, cy) {
    this.stopView();
    const r = this.host.getBoundingClientRect();
    const x = cx ?? r.width / 2;
    const y = cy ?? r.height / 2;
    const k = Math.min(4, Math.max(0.15, this.k * f));
    this.tx = x - ((x - this.tx) * k) / this.k;
    this.ty = y - ((y - this.ty) * k) / this.k;
    this.k = k;
    this.applyTransform();
  }

  /** Brings a node into view (near the top, so an on-screen keyboard does not cover it). */
  reveal(id, top = false) {
    const n = this.layout?.byId.get(id);
    if (!n) return;
    this.stopView();
    const r = this.host.getBoundingClientRect();
    const sx = n.x * this.k + this.tx;
    const sy = n.y * this.k + this.ty;
    const margin = 40;
    if (top) {
      this.tx += r.width / 2 - sx;
      this.ty += r.height * 0.28 - sy;
    } else {
      if (sx < margin || sx > r.width - margin) this.tx += r.width / 2 - sx;
      if (sy < margin || sy > r.height - margin) this.ty += r.height / 2 - sy;
    }
    this.applyTransform();
  }

  paintSelection() {
    for (const g of this.world.querySelectorAll('.mm-node')) g.classList.toggle('sel', g.dataset.id === this.selected || this.picked.has(g.dataset.id));
  }

  /** Selects one topic (null: none). `keep` leaves the other picked topics picked. */
  select(id, { keep = false } = {}) {
    this.selected = id;
    if (!keep) this.picked.clear();
    if (id && (keep || this.multi)) this.picked.add(id);
    this.paintSelection();
    if (id) this.reveal(id);
    this.onSelect(id);
  }

  /** Several topics at once (after paste, duplicate, select all). */
  selectMany(ids) {
    const list = ids.filter((id) => this.map.nodes.some((n) => n.id === id));
    this.picked = new Set(list.length > 1 || this.multi ? list : []);
    this.selected = list[0] ?? null;
    this.paintSelection();
    this.onSelect(this.selected);
  }

  /** Adds a topic to the picked ones, or takes it out (Ctrl-click, เลือก mode). */
  togglePick(id) {
    if (!this.picked.size && this.selected && this.selected !== id) this.picked.add(this.selected);
    if (this.picked.has(id)) {
      this.picked.delete(id);
      if (this.selected === id) this.selected = [...this.picked].at(-1) ?? null;
    } else {
      this.picked.add(id);
      this.selected = id;
    }
    if (this.picked.size === 1 && !this.multi) this.picked.clear();
    this.paintSelection();
    this.onSelect(this.selected);
  }

  setMulti(on) {
    this.multi = on;
    if (on && this.selected) this.picked.add(this.selected);
    if (!on && this.picked.size) {
      this.picked.clear();
      this.paintSelection();
    }
    this.onSelect(this.selected);
  }

  change(map, select, label = '') {
    this.lastTap = null;
    this.map = map;
    if (select !== undefined) {
      this.selected = select;
      this.picked.clear();
      if (select && this.multi) this.picked.add(select);
    }
    const has = new Set(map.nodes.map((n) => n.id));
    for (const id of this.picked) if (!has.has(id)) this.picked.delete(id);
    this.render();
    this.onChange(map, label);
    this.onSelect(this.selected);
  }

  // ---- editing --------------------------------------------------------------

  addChild() {
    if (!this.editable) return;
    const parent = this.selected ?? M.rootOf(this.map).id;
    const { map, id } = M.addChild(this.map, parent);
    this.change(map, id, 'เพิ่มหัวข้อย่อย');
    this.edit(id, true);
  }

  addSibling(before = false) {
    if (!this.editable) return;
    const at = this.selected ?? M.rootOf(this.map).id;
    const { map, id } = M.addSibling(this.map, at, undefined, { before });
    this.change(map, id, 'เพิ่มหัวข้อ');
    this.edit(id, true);
  }

  /** Ctrl+Enter: a new topic that holds the chosen ones. */
  addParent() {
    if (!this.editable) return;
    const { map, id } = M.addParent(this.map, this.selection());
    if (!id) return;
    this.change(map, id, 'เพิ่มหัวข้อแม่');
    this.edit(id, true);
  }

  remove() {
    if (!this.editable) return false;
    const ids = this.selection().filter((id) => this.map.nodes.find((n) => n.id === id)?.parent != null);
    if (!ids.length) return false;
    const first = this.map.nodes.find((n) => n.id === ids[0]);
    const sibs = M.childrenOf(this.map, first.parent).filter((n) => !ids.includes(n.id));
    const after = sibs.find((n) => this.map.nodes.indexOf(n) > this.map.nodes.indexOf(first)) ?? sibs.at(-1);
    this.change(M.removeNodes(this.map, ids), after?.id ?? first.parent, ids.length > 1 ? `ลบ ${ids.length} หัวข้อ` : 'ลบหัวข้อ');
    return true;
  }

  toggle() {
    const id = this.selected;
    if (!id || !M.childrenOf(this.map, id).length) return;
    this.change(M.toggleNode(this.map, id), id, this.map.nodes.find((n) => n.id === id)?.collapsed ? 'กางกิ่ง' : 'พับกิ่ง');
  }

  /** * opens every branch, / folds them all. */
  foldAll(collapsed) {
    const next = M.setAllCollapsed(this.map, collapsed);
    if (next === this.map) return;
    // a selected topic folded away: its branch on the surface is selected instead
    const hidden = this.selected ? M.pathOf(next, this.selected).slice(0, -1).find((n) => n.collapsed) : null;
    this.change(next, hidden ? hidden.id : this.selected, collapsed ? 'พับทุกกิ่ง' : 'กางทุกกิ่ง');
    this.fit(32, { readable: true, smooth: true });
  }

  move(step) {
    if (!this.selected) return;
    this.change(M.moveNode(this.map, this.selected, step), this.selected, 'สลับลำดับ');
  }

  duplicate() {
    const { map, ids } = M.duplicate(this.map, this.selection());
    if (!ids.length) return;
    this.change(map, ids[0], 'ทำสำเนา');
    this.selectMany(ids);
  }

  selectAll() {
    this.selectMany(this.map.nodes.map((n) => n.id));
  }

  /** Edits a node's text in place. `fresh`: a just-added node (Escape removes it). */
  edit(id = this.selected, fresh = false) {
    if (!this.editable || !id) return;
    this.reveal(id, true);
    const g = this.world.querySelector(`.mm-node[data-id="${CSS.escape(id)}"]`);
    const n = this.layout.byId.get(id);
    if (!g || !n) return;
    // where the topic ends up (it may still be growing or gliding there)
    const box = { left: (n.x - n.w / 2) * this.k + this.tx, top: (n.y - n.h / 2) * this.k + this.ty, width: n.w * this.k, height: n.h * this.k };
    const host = { left: 0, top: 0 };
    const st = M.styleAt(n.depth);
    const ta = document.createElement('textarea');
    ta.className = `mm-edit d${Math.min(n.depth, 2)}`;
    ta.value = n.text;
    ta.rows = 1;
    ta.setAttribute('aria-label', 'แก้ข้อความหัวข้อ');
    Object.assign(ta.style, {
      left: `${box.left - host.left}px`,
      top: `${box.top - host.top}px`,
      minWidth: `${Math.max(box.width, 140)}px`,
      minHeight: `${box.height}px`,
      fontSize: `${st.size * this.k}px`,
      fontWeight: st.weight,
    });
    this.host.append(ta);
    ta.focus();
    ta.select();
    let done = false;
    const finish = (save) => {
      if (done) return;
      done = true;
      const text = ta.value.trim();
      ta.remove();
      // a new topic and its first words are one step to undo ('join')
      if (save && text && text !== n.text) this.change(M.renameNode(this.map, id, text), id, fresh ? 'join' : 'แก้ข้อความ');
      else if (!save && fresh) this.change(M.removeNode(this.map, id), n.parent, 'join');
      this.svg.focus({ preventScroll: true });
    };
    ta.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        finish(true);
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        finish(false);
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        finish(true);
        this.addChild();
      }
    });
    ta.addEventListener('blur', () => finish(true));
    this.editing = ta;
  }

  // ---- dragging a topic -------------------------------------------------------------

  toWorld(clientX, clientY) {
    const r = this.host.getBoundingClientRect();
    return { x: (clientX - r.left - this.tx) / this.k, y: (clientY - r.top - this.ty) / this.k };
  }

  startDrag(id) {
    if (!this.selection().includes(id)) this.select(id, { keep: this.multi });
    const ids = M.topLevel(this.map, this.selection()).filter((x) => this.map.nodes.find((n) => n.id === x)?.parent != null);
    if (!ids.length) return false;
    const moving = new Set(ids.flatMap((x) => M.subtree(this.map, x).map((n) => n.id)));
    for (const g of this.world.querySelectorAll('.mm-node')) if (moving.has(g.dataset.id)) g.classList.add('lifted');
    const n = this.layout.byId.get(id);
    const ghost = document.createElementNS(NS, 'g');
    ghost.classList.add('mm-ghost');
    const label = `${n.text.length > 24 ? `${n.text.slice(0, 23)}…` : n.text}${ids.length > 1 ? `  +${ids.length - 1}` : ''}`;
    const w = Math.min(280, measure(label, M.STYLE[2]) + 28);
    // lifted: it pops up under the finger (styles.css .mm-lift)
    ghost.innerHTML = `<g class="mm-lift"><rect x="${-w / 2}" y="-18" width="${w}" height="36" rx="12"/><text text-anchor="middle" y="6" font-size="15" font-weight="600">${esc(label)}</text></g>`;
    const line = document.createElementNS(NS, 'path');
    line.classList.add('mm-drop-line');
    this.world.append(line, ghost);
    this.drag = { ids, moving, ghost, line, target: null, where: null, home: { x: n.x, y: n.y }, at: { x: n.x, y: n.y } };
    return true;
  }

  updateDrag(clientX, clientY) {
    const d = this.drag;
    const p = this.toWorld(clientX, clientY);
    d.at = { x: p.x, y: p.y - 34 };
    d.ghost.setAttribute('transform', `translate(${p.x.toFixed(1)} ${(p.y - 34).toFixed(1)})`);
    // near an edge: the map slides along
    const r = this.host.getBoundingClientRect();
    const edge = 36;
    const dx = clientX - r.left < edge ? 10 : r.right - clientX < edge ? -10 : 0;
    const dy = clientY - r.top < edge ? 10 : r.bottom - clientY < edge ? -10 : 0;
    if (dx || dy) {
      this.tx += dx;
      this.ty += dy;
      this.applyTransform();
    }
    let target = null;
    for (const n of this.layout.nodes) {
      if (d.moving.has(n.id)) continue;
      const pad = 10;
      if (p.x >= n.x - n.w / 2 - pad && p.x <= n.x + n.w / 2 + pad && p.y >= n.y - n.h / 2 - pad && p.y <= n.y + n.h / 2 + pad) {
        target = n;
        break;
      }
    }
    let where = null;
    if (target) {
      const rel = (p.y - (target.y - target.h / 2)) / target.h;
      where = target.depth === 0 ? 'child' : rel < 0.28 ? 'before' : rel > 0.72 ? 'after' : 'child';
    }
    if (target?.id !== d.target?.id || where !== d.where) {
      this.world.querySelector('.mm-node.drop')?.classList.remove('drop');
      d.line.setAttribute('d', '');
      if (target && where === 'child') this.world.querySelector(`[data-id="${CSS.escape(target.id)}"]`)?.classList.add('drop');
      if (target && where !== 'child') {
        const y = where === 'before' ? target.y - target.h / 2 - 5 : target.y + target.h / 2 + 5;
        d.line.setAttribute('d', `M${(target.x - target.w / 2).toFixed(1)} ${y.toFixed(1)}h${target.w.toFixed(1)}`);
      }
      d.target = target;
      d.where = where;
    }
  }

  endDrag(drop) {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    d.line.remove();
    for (const g of this.world.querySelectorAll('.lifted, .drop')) g.classList.remove('lifted', 'drop');
    const next = drop && d.target ? M.moveNodes(this.map, d.ids, d.target.id, d.where) : this.map;
    // dropped: the ghost settles into its new place; not dropped: it flies back home
    const t = next !== this.map ? d.target : null;
    this.flyGhost(d.ghost, d.at, t ? { x: t.x, y: t.y } : d.home, !!t);
    if (next === this.map) return;
    this.onCommand('buzz', d.ids[0]);
    const keep = this.selection();
    this.change(next, keep[0], d.ids.length > 1 ? `ย้าย ${d.ids.length} หัวข้อ` : 'ย้ายหัวข้อ');
    if (keep.length > 1) this.selectMany(keep);
  }

  /** The drag ghost goes from where it is to `to`, shrinking and fading (then it is removed). */
  flyGhost(ghost, from, to, dropped) {
    if (calm() || !from) return ghost.remove();
    ghost.style.pointerEvents = 'none';
    this.world.append(ghost); // after a redraw it stays on top
    const start = performance.now();
    const dur = dropped ? 0.26 : GLIDE_S;
    const step = (now) => {
      const t = (now - start) / 1000;
      if (t >= dur || !ghost.isConnected) return ghost.remove();
      const e = dropped ? 1 - Math.pow(1 - t / dur, 3) : spring(t, ...GLIDE);
      const s = dropped ? 1 - 0.5 * e : 1 - 0.25 * Math.min(1, e);
      ghost.setAttribute('transform', `translate(${lerp(from.x, to.x, e).toFixed(1)} ${lerp(from.y, to.y, e).toFixed(1)}) scale(${s.toFixed(3)})`);
      ghost.style.opacity = String(Math.max(0, dropped ? 1 - e : 1 - Math.min(1, t / dur) ** 2));
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  // ---- input ------------------------------------------------------------------

  bind() {
    const svg = this.svg;
    svg.tabIndex = 0;
    let downAt = null;
    let hold = 0;
    svg.addEventListener('pointerdown', (e) => {
      this.stopView();
      if (e.button > 0) return; // the right button opens the menu (contextmenu)
      svg.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pointers.size === 1) {
        const id = e.target.closest?.('.mm-node')?.dataset.id ?? null;
        const onGlyph = !!e.target.closest?.('.mm-glyph, .mm-fold');
        const touch = e.pointerType === 'touch';
        downAt = { x: e.clientX, y: e.clientY, tx: this.tx, ty: this.ty, moved: false, target: e.target, id, touch, mods: e.ctrlKey || e.metaKey || e.shiftKey, dragOk: this.editable && !!id && !touch && !onGlyph, held: false };
        clearTimeout(hold);
        // a finger held still on a topic: drag it, or let go for the menu
        if (this.editable && id && touch && !onGlyph)
          hold = setTimeout(() => {
            if (!downAt || downAt.moved || this.pointers.size !== 1) return;
            downAt.held = true;
            downAt.dragOk = true;
            this.onCommand('buzz', id);
            if (!this.selection().includes(id)) this.select(id, { keep: this.multi });
            this.world.querySelector(`[data-id="${CSS.escape(id)}"]`)?.classList.add('held');
          }, HOLD_MS);
      }
      if (this.pointers.size === 2) {
        clearTimeout(hold);
        if (this.drag) this.endDrag(false);
        const [a, b] = [...this.pointers.values()];
        this.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), k: this.k };
        if (downAt) downAt.moved = true;
      }
    });
    svg.addEventListener('pointermove', (e) => {
      if (!this.pointers.has(e.pointerId)) return;
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const r = this.host.getBoundingClientRect();
      if (this.pointers.size >= 2 && this.pinch) {
        const [a, b] = [...this.pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        this.zoomBy((this.pinch.k * d) / this.pinch.d / this.k, (a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top);
        return;
      }
      if (!downAt) return;
      if (this.drag) {
        this.updateDrag(e.clientX, e.clientY);
        return;
      }
      const dx = e.clientX - downAt.x;
      const dy = e.clientY - downAt.y;
      if (!downAt.moved && Math.hypot(dx, dy) < 6) return;
      downAt.moved = true;
      clearTimeout(hold);
      if (downAt.dragOk) {
        this.world.querySelector('.held')?.classList.remove('held');
        if (this.startDrag(downAt.id)) {
          this.updateDrag(e.clientX, e.clientY);
          return;
        }
        downAt.dragOk = false;
      }
      this.tx = downAt.tx + dx;
      this.ty = downAt.ty + dy;
      this.applyTransform();
    });
    const up = (e) => {
      this.pointers.delete(e.pointerId);
      if (this.pointers.size < 2) this.pinch = null;
      clearTimeout(hold);
      if (this.drag) {
        if (!this.pointers.size) {
          this.endDrag(e.type === 'pointerup');
          downAt = null;
        }
        return;
      }
      if (!downAt || this.pointers.size) return;
      const at = downAt;
      downAt = null;
      this.world.querySelector('.held')?.classList.remove('held');
      if (at.moved) return;
      if (at.held) {
        this.onMenu?.(at.id, { x: at.x, y: at.y, held: true });
        return;
      }
      if (e.type !== 'pointerup') return;
      const id = at.id;
      const now = Date.now();
      if (id && at.target.closest?.('.mm-check')) return this.onCommand('tick', id);
      if (id && at.target.closest?.('.mm-open')) return this.onCommand('open', id);
      // a second tap on the same topic edits it (not when something changed in between)
      if (id && this.lastTap?.id === id && now - this.lastTap.t < 350 && !this.multi && !at.mods) {
        this.lastTap = null;
        this.edit(id);
        return;
      }
      this.lastTap = { id, t: now };
      if (at.target.closest?.('.mm-fold') && id) {
        this.selected = id;
        this.toggle();
        return;
      }
      if (id && (this.multi || at.mods)) return this.togglePick(id);
      if (!id && this.multi) return;
      this.select(id);
    };
    svg.addEventListener('pointerup', up);
    svg.addEventListener('pointercancel', up);
    svg.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      // a held finger opens the menu itself when it lets go (and may drag first)
      if (e.pointerType === 'touch' || downAt?.touch || !this.editable) return;
      const id = e.target.closest?.('.mm-node')?.dataset.id;
      if (!id) return;
      if (!this.selection().includes(id)) this.select(id);
      this.onMenu?.(id, { x: e.clientX, y: e.clientY });
    });
    svg.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.stopView();
        const r = this.host.getBoundingClientRect();
        if (e.ctrlKey || e.metaKey) this.zoomBy(Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top);
        else {
          this.tx -= e.deltaX;
          this.ty -= e.deltaY;
          this.applyTransform();
        }
      },
      { passive: false },
    );
    svg.addEventListener('keydown', (e) => this.key(e));
  }

  /** XMind's keys (see the top of this file). Arrows move around; F2 or Space edits. */
  key(e) {
    if (e.target !== this.svg || !this.map || e.isComposing) return;
    const sel = this.selected;
    const ctrl = e.ctrlKey || e.metaKey;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const run = (fn) => {
      e.preventDefault();
      fn();
    };
    if (ctrl) {
      if (k === 'z') return run(() => this.onCommand(e.shiftKey ? 'redo' : 'undo'));
      if (k === 'y') return run(() => this.onCommand('redo'));
      if (k === '0') return run(() => this.fit(32, { smooth: true }));
      if (!this.editable) return;
      if (k === 'a') return run(() => this.selectAll());
      if (!sel) return;
      if (k === 'c') return run(() => this.onCommand('copy', sel));
      if (k === 'x') return run(() => this.onCommand('cut', sel));
      if (k === 'v') return this.onCommand('paste-key', sel); // the browser's paste event brings what other apps copied
      if (k === 'd') return run(() => this.duplicate());
      if (k === 'Enter') return run(() => this.addParent());
      return;
    }
    if (e.altKey && (k === 'ArrowUp' || k === 'ArrowDown')) return sel && this.editable && run(() => this.move(k === 'ArrowUp' ? -1 : 1));
    if (e.altKey) return;
    const keys = {
      '+': () => this.zoomBy(1.2),
      '=': () => this.zoomBy(1.2),
      '-': () => this.zoomBy(1 / 1.2),
      0: () => this.fit(32, { smooth: true }),
      Escape: () => (this.multi ? this.onCommand('multi-off') : this.picked.size ? this.select(sel) : this.select(null)),
      ArrowLeft: () => this.walk('left'),
      ArrowRight: () => this.walk('right'),
      ArrowUp: () => this.walk('up'),
      ArrowDown: () => this.walk('down'),
    };
    const editing = {
      Tab: () => this.addChild(),
      Enter: () => (sel ? this.addSibling(e.shiftKey) : this.select(M.rootOf(this.map).id)),
      F2: () => this.edit(),
      ' ': () => this.edit(),
      Delete: () => this.remove(),
      Backspace: () => this.remove(),
      '*': () => this.foldAll(false),
      '/': () => this.foldAll(true),
    };
    if (e.key === 'Escape' && !this.multi && !this.picked.size && !sel) return; // the sheet closes
    const fn = keys[e.key] ?? (this.editable ? editing[e.key] : null);
    if (!fn) return;
    if (!sel && ['Tab', 'F2', ' ', 'Delete', 'Backspace'].includes(e.key)) return;
    if (!sel && e.key.startsWith('Arrow')) return run(() => this.select(M.rootOf(this.map).id));
    run(fn);
  }

  walk(dir) {
    const L = this.layout;
    const cur = L.byId.get(this.selected) ?? L.byId.get(M.rootOf(this.map).id);
    if (!cur) return;
    let next = null;
    if (dir === 'up' || dir === 'down') {
      const sibs = L.nodes.filter((n) => n.parent === cur.parent && n.side === cur.side).sort((a, b) => a.y - b.y);
      next = sibs[sibs.indexOf(cur) + (dir === 'up' ? -1 : 1)];
    } else {
      const outward = (dir === 'right' ? 1 : -1) === (cur.side || (dir === 'right' ? 1 : -1));
      if (cur.depth === 0) next = L.nodes.filter((n) => n.parent === cur.id && n.side === (dir === 'right' ? 1 : -1)).sort((a, b) => Math.abs(a.y) - Math.abs(b.y))[0];
      else if (outward) next = L.nodes.filter((n) => n.parent === cur.id).sort((a, b) => Math.abs(a.y - cur.y) - Math.abs(b.y - cur.y))[0];
      else next = L.byId.get(cur.parent);
    }
    if (next) this.select(next.id);
  }

  // ---- export -------------------------------------------------------------------

  /** The whole map as a PNG (drawn with the same fonts and colours, ticks and dates included). */
  async png(scale = 2) {
    const marks = new Map();
    const decor = this.decor
      ? (node) => {
          const d = this.decor(node);
          if (d) marks.set(node.id, d);
          return d;
        }
      : null;
    const L = M.layoutMap(this.map, measure, { decor });
    const pad = 40;
    const { minX, maxX, minY, maxY } = L.bounds;
    const w = Math.ceil(maxX - minX + pad * 2);
    const h = Math.ceil(maxY - minY + pad * 2);
    const canvas = document.createElement('canvas');
    canvas.width = Math.min(8000, w * scale);
    canvas.height = Math.min(8000, h * scale);
    const s = Math.min(scale, canvas.width / w, canvas.height / h);
    const ctx = canvas.getContext('2d');
    const css = getComputedStyle(this.host);
    const bg = css.getPropertyValue('--mm-bg').trim() || '#ffffff';
    const ink = css.getPropertyValue('--mm-ink').trim() || '#111';
    const rootFill = css.getPropertyValue('--mm-root').trim() || '#0381fe';
    const dim = css.getPropertyValue('--mm-dim').trim() || '#777';
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.scale(s, s);
    ctx.translate(pad - minX, pad - minY);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const e of L.edges) {
      const a = L.byId.get(e.from);
      const b = L.byId.get(e.to);
      ctx.strokeStyle = b.color;
      ctx.lineWidth = b.depth === 1 ? 3 : b.depth === 2 ? 2.2 : 1.6;
      ctx.stroke(new Path2D(M.edgePath(a, b)));
    }
    for (const n of L.nodes) {
      const d = marks.get(n.id);
      const { tx: rx, anchor, gx, st } = placeText(n);
      const x = n.x - n.w / 2;
      const y = n.y - n.h / 2;
      if (n.depth < 2) {
        ctx.fillStyle = n.depth === 0 ? rootFill : tint(n.color, 0.16, bg);
        ctx.beginPath();
        ctx.roundRect(x, y, n.w, n.h, n.depth === 0 ? Math.min(22, n.h / 2) : 14);
        ctx.fill();
      } else {
        ctx.strokeStyle = n.color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(x, y + n.h - 3);
        ctx.lineTo(x + n.w, y + n.h - 3);
        ctx.stroke();
      }
      const fg = n.depth === 0 ? '#fff' : ink;
      if (d?.mark) drawGlyph(ctx, d.mark, x + gx, y + st.padY + st.line / 2, fg);
      ctx.fillStyle = fg;
      ctx.globalAlpha = d?.mark === 'done' ? 0.55 : 1;
      ctx.font = FONT(st);
      ctx.textAlign = anchor === 'middle' ? 'center' : anchor === 'end' ? 'right' : 'left';
      n.lines.forEach((l, i) => {
        const ly = y + st.padY + st.line * i + st.line * 0.72;
        ctx.fillText(l, x + rx, ly);
        if (d?.mark === 'done') {
          const lw = ctx.measureText(l).width;
          const lx = anchor === 'middle' ? x + rx - lw / 2 : anchor === 'end' ? x + rx - lw : x + rx;
          ctx.fillRect(lx, ly - st.size * 0.32, lw, 1.5);
        }
      });
      ctx.globalAlpha = 1;
      if (n.sub) {
        ctx.fillStyle = n.depth === 0 ? '#fff' : dim;
        ctx.font = FONT(M.SUB);
        ctx.fillText(n.sub, x + rx, y + st.padY + st.line * n.lines.length + M.SUB.line * 0.62);
      }
    }
    return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  }

  destroy() {
    this.ro.disconnect();
    this.svg.remove();
  }
}

/** The same icons as glyph(), for the PNG. */
function drawGlyph(ctx, mark, ox, oy, color) {
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  if (mark === 'task' || mark === 'done') {
    ctx.roundRect(ox, oy - 8, 16, 16, 4.5);
    ctx.stroke();
    if (mark !== 'done') return;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(ox + 3.6, oy + 0.2);
    ctx.lineTo(ox + 6.6, oy + 3.2);
    ctx.lineTo(ox + 12.4, oy - 3.2);
    ctx.stroke();
    return;
  }
  if (mark === 'memo') {
    ctx.moveTo(ox + 2, oy - 8);
    ctx.lineTo(ox + 10, oy - 8);
    ctx.lineTo(ox + 14, oy - 4);
    ctx.lineTo(ox + 14, oy + 8);
    ctx.lineTo(ox + 2, oy + 8);
    ctx.closePath();
    ctx.moveTo(ox + 5, oy - 1);
    ctx.lineTo(ox + 11, oy - 1);
    ctx.moveTo(ox + 5, oy + 3);
    ctx.lineTo(ox + 9, oy + 3);
  } else ctx.arc(ox + 8, oy, 7, 0, Math.PI * 2);
  ctx.stroke();
}

/** A colour mixed with the background (for filled branch boxes in the PNG). */
function tint(hex, amount, bg) {
  const p = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [r, g, b] = p(hex);
  const [R, G, B] = /^#[0-9a-f]{6}$/i.test(bg) ? p(bg) : [255, 255, 255];
  const mix = (c, C) => Math.round(C + (c - C) * amount);
  return `rgb(${mix(r, R)} ${mix(g, G)} ${mix(b, B)})`;
}
