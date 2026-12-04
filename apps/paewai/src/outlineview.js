// The outline view of a mind map (XMind's Outliner): the same map as indented rows to type in.
// Enter adds a topic below, Tab moves it in under the one above, Shift+Tab moves it out,
// Backspace on an empty row removes it, ↑/↓ go between rows and Alt+↑/↓ reorder. Like the map
// canvas (mapview.js) it only edits the map and hands it on through onChange(map, label).

import * as M from './lib/mindmap.js';
import { flip } from './motion.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export class OutlineView {
  constructor(host, { onChange = () => {}, onSelect = () => {}, onCommand = () => {}, onMenu = null, decor = null } = {}) {
    Object.assign(this, { host, onChange, onSelect, onCommand, onMenu, decor });
    this.selected = null;
    this.el = document.createElement('div');
    this.el.className = 'ol';
    this.el.setAttribute('role', 'tree');
    host.append(this.el);
    this.bind();
  }

  selection() {
    return this.selected ? [this.selected] : [];
  }

  set(map) {
    // what is being typed and not saved yet stays in its row
    const active = this.inputOf(document.activeElement);
    const typing = active && { id: active.dataset.id, value: active.value, start: active.selectionStart, end: active.selectionEnd };
    this.map = map;
    if (this.selected && !map.nodes.some((n) => n.id === this.selected)) this.selected = null;
    this.render();
    if (typing) {
      const input = this.row(typing.id);
      if (input) {
        input.value = typing.value;
        input.focus({ preventScroll: true });
        input.setSelectionRange(typing.start, typing.end);
      }
    }
  }

  inputOf(el) {
    return el?.classList?.contains('ol-text') && this.el.contains(el) ? el : null;
  }

  row(id) {
    return id ? this.el.querySelector(`.ol-text[data-id="${CSS.escape(id)}"]`) : null;
  }

  render() {
    if (!this.map) return;
    // rows added, removed, moved or folded glide (motion.js); typing in a row moves nothing
    flip(() => this.draw(), { root: this.el });
  }

  draw() {
    const rows = M.flatten(this.map);
    this.el.innerHTML = rows
      .map(({ node, depth, kids }) => {
        const d = this.decor?.(node) ?? null;
        const fold = kids
          ? `<button type="button" class="ol-fold${node.collapsed ? ' shut' : ''}" data-fold="${esc(node.id)}" aria-label="${node.collapsed ? `กาง (${kids})` : 'พับ'}" tabindex="-1"><svg aria-hidden="true"><use href="#i-fold"/></svg>${node.collapsed ? `<small>${kids}</small>` : ''}</button>`
          : `<span class="ol-dot" aria-hidden="true"></span>`;
        const mark = d?.mark;
        const icon =
          mark === 'task' || mark === 'done'
            ? `<button type="button" class="ol-check${mark === 'done' ? ' on' : ''}" data-tick="${esc(node.id)}" aria-label="${mark === 'done' ? 'ทำเสร็จแล้ว' : 'ติ๊กว่าเสร็จ'}" tabindex="-1">${mark === 'done' ? '<svg aria-hidden="true"><use href="#i-check"/></svg>' : ''}</button>`
            : mark
              ? `<button type="button" class="ol-link${mark === 'missing' ? ' gone' : ''}" data-open="${esc(node.id)}" aria-label="เปิดโน้ต" tabindex="-1"><svg aria-hidden="true"><use href="#i-note"/></svg></button>`
              : '';
        const sub = d?.sub ? `<small class="ol-sub${d.late ? ' late' : ''}">${esc(d.sub)}</small>` : '';
        const sel = node.id === this.selected ? ' sel' : '';
        return `<div class="ol-row d${Math.min(depth, 2)}${sel}${mark === 'done' ? ' done' : ''}" role="treeitem" aria-level="${depth + 1}" style="--depth:${depth}" data-row="${esc(node.id)}" data-flip="o:${esc(node.id)}">${fold}${icon}<span class="ol-main"><input class="ol-text" data-id="${esc(node.id)}" value="${esc(node.text)}" enterkeyhint="next" autocomplete="off" aria-label="หัวข้อ">${sub}</span><button type="button" class="ol-more" data-menu="${esc(node.id)}" aria-label="เมนูหัวข้อนี้" tabindex="-1"><svg aria-hidden="true"><use href="#i-more"/></svg></button></div>`;
      })
      .join('');
  }

  /** Saves what was typed in the focused row (before any other change). */
  flush() {
    const input = this.inputOf(document.activeElement);
    if (!input) return;
    const node = this.map.nodes.find((n) => n.id === input.dataset.id);
    const text = M.cleanText(input.value);
    if (node && text && text !== node.text) this.change(M.renameNode(this.map, node.id, text), undefined, 'แก้ข้อความ', { keepFocus: true });
  }

  select(id, { focus = true } = {}) {
    this.selected = id;
    for (const r of this.el.querySelectorAll('.ol-row')) r.classList.toggle('sel', r.dataset.row === id);
    if (focus) this.focusRow(id);
    this.onSelect(id);
  }

  focusRow(id, { end = true } = {}) {
    const input = this.row(id);
    if (!input) return;
    input.focus({ preventScroll: true });
    input.scrollIntoView({ block: 'nearest' });
    if (end) input.setSelectionRange(input.value.length, input.value.length);
  }

  change(map, select, label = '', { keepFocus = false } = {}) {
    if (map === this.map) return;
    this.map = map;
    if (select !== undefined) this.selected = select;
    if (keepFocus) {
      this.set(map);
    } else {
      this.render();
      if (this.selected) this.focusRow(this.selected);
    }
    this.onChange(map, label);
    this.onSelect(this.selected);
  }

  // ---- the same editing as the map canvas ---------------------------------------------

  addChild() {
    this.flush();
    const parent = this.selected ?? M.rootOf(this.map).id;
    const { map, id } = M.addChild(this.map, parent, 'หัวข้อใหม่');
    this.change(map, id, 'เพิ่มหัวข้อย่อย');
    this.row(id)?.select();
  }

  addSibling(before = false) {
    this.flush();
    const at = this.selected ?? M.rootOf(this.map).id;
    const { map, id } = M.addSibling(this.map, at, undefined, { before });
    this.change(map, id, 'เพิ่มหัวข้อ');
    this.row(id)?.select();
  }

  addParent() {
    this.flush();
    const { map, id } = M.addParent(this.map, this.selection());
    if (!id) return;
    this.change(map, id, 'เพิ่มหัวข้อแม่');
    this.row(id)?.select();
  }

  edit() {
    this.row(this.selected)?.select();
  }

  indent() {
    this.flush();
    if (this.selected) this.change(M.indent(this.map, this.selected), this.selected, 'ย่อหน้าเข้า');
  }

  outdent() {
    this.flush();
    if (this.selected) this.change(M.outdent(this.map, this.selected), this.selected, 'ย่อหน้าออก');
  }

  move(step) {
    this.flush();
    if (this.selected) this.change(M.moveNode(this.map, this.selected, step), this.selected, 'สลับลำดับ');
  }

  toggle(id = this.selected) {
    this.flush();
    if (!id || !M.childrenOf(this.map, id).length) return;
    this.change(M.toggleNode(this.map, id), id, this.map.nodes.find((n) => n.id === id)?.collapsed ? 'กางกิ่ง' : 'พับกิ่ง');
  }

  foldAll(collapsed) {
    this.flush();
    const next = M.setAllCollapsed(this.map, collapsed);
    const hidden = this.selected ? M.pathOf(next, this.selected).slice(0, -1).find((n) => n.collapsed) : null;
    this.change(next, hidden ? hidden.id : this.selected, collapsed ? 'พับทุกกิ่ง' : 'กางทุกกิ่ง');
  }

  duplicate() {
    this.flush();
    const { map, ids } = M.duplicate(this.map, this.selection());
    if (ids.length) this.change(map, ids[0], 'ทำสำเนา');
  }

  /** Removes the row; the one above it gets the focus. */
  remove() {
    this.flush();
    const node = this.map.nodes.find((n) => n.id === this.selected);
    if (!node || node.parent == null) return false;
    const rows = M.flatten(this.map).map((r) => r.node.id);
    const above = rows[rows.indexOf(node.id) - 1] ?? node.parent;
    this.change(M.removeNode(this.map, node.id), above, 'ลบหัวข้อ');
    return true;
  }

  // ---- input ------------------------------------------------------------------

  bind() {
    this.el.addEventListener('focusin', (e) => {
      const input = this.inputOf(e.target);
      if (input && input.dataset.id !== this.selected) this.select(input.dataset.id, { focus: false });
    });
    this.el.addEventListener('change', (e) => {
      const input = this.inputOf(e.target);
      if (!input) return;
      const node = this.map.nodes.find((n) => n.id === input.dataset.id);
      const text = M.cleanText(input.value);
      if (!node) return;
      if (!text) input.value = node.text;
      else if (text !== node.text) this.change(M.renameNode(this.map, node.id, text), undefined, 'แก้ข้อความ', { keepFocus: true });
    });
    this.el.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) {
        const row = e.target.closest('.ol-row');
        if (row && !e.target.closest('input')) this.select(row.dataset.row);
        return;
      }
      if (b.dataset.fold) this.toggle(b.dataset.fold);
      if (b.dataset.tick) this.onCommand('tick', b.dataset.tick);
      if (b.dataset.open) this.onCommand('open', b.dataset.open);
      if (b.dataset.menu) {
        this.flush();
        this.select(b.dataset.menu, { focus: false });
        const r = b.getBoundingClientRect();
        this.onMenu?.(b.dataset.menu, { x: r.right, y: r.bottom });
      }
    });
    this.el.addEventListener('keydown', (e) => this.key(e));
  }

  key(e) {
    const input = this.inputOf(e.target);
    if (!input || e.isComposing) return;
    const id = input.dataset.id;
    const ctrl = e.ctrlKey || e.metaKey;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const run = (fn) => {
      e.preventDefault();
      fn();
    };
    if (ctrl && k === 'z') return run(() => (this.flush(), this.onCommand(e.shiftKey ? 'redo' : 'undo')));
    if (ctrl && k === 'y') return run(() => (this.flush(), this.onCommand('redo')));
    if (ctrl && k === 'd') return run(() => this.duplicate());
    if (ctrl && k === 'Enter') return run(() => this.addParent());
    if (e.altKey && (k === 'ArrowUp' || k === 'ArrowDown')) return run(() => this.move(k === 'ArrowUp' ? -1 : 1));
    if (ctrl || e.altKey) return;
    const rows = M.flatten(this.map).map((r) => r.node.id);
    const at = rows.indexOf(id);
    if (k === 'Enter') return run(() => (at === 0 ? this.addChild() : this.addSibling(e.shiftKey)));
    if (k === 'Tab') return run(() => (e.shiftKey ? this.outdent() : this.indent()));
    if (k === 'ArrowUp' && at > 0) return run(() => this.select(rows[at - 1]));
    if (k === 'ArrowDown' && at < rows.length - 1) return run(() => this.select(rows[at + 1]));
    if (k === 'Backspace' && !input.value && at > 0 && !M.childrenOf(this.map, id).length) return run(() => this.remove());
  }

  destroy() {
    this.el.remove();
  }
}
