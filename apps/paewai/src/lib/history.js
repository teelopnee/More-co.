// Undo and redo for the mind map screen, many steps (Ctrl+Z / Ctrl+Y like XMind).
//
// A step is a patch: the items that one action changed, before and after, in the lists it may
// touch (maps, tasks, notes). Undo puts the "before" items back and leaves everything else as it
// is, so a reminder ticked meanwhile or an edit synced from another device is not undone with it.

export const LISTS = ['maps', 'tasks', 'memos'];

/** What changed from `prev` to `next`: { list: [{ id, before, after }] } (null: nothing changed). */
export function diff(prev, next, lists = LISTS) {
  const patch = {};
  for (const list of lists) {
    const a = new Map((prev?.[list] ?? []).map((i) => [i.id, i]));
    const b = new Map((next?.[list] ?? []).map((i) => [i.id, i]));
    const changes = [];
    for (const [id, item] of b) if (a.get(id) !== item) changes.push({ id, before: a.get(id) ?? null, after: item });
    for (const [id, item] of a) if (!b.has(id)) changes.push({ id, before: item, after: null });
    if (changes.length) patch[list] = changes;
  }
  return Object.keys(patch).length ? patch : null;
}

/** Puts one side of a patch into the state: 'before' (undo) or 'after' (redo). */
export function apply(state, patch, side) {
  let out = state;
  for (const [list, changes] of Object.entries(patch ?? {})) {
    const items = [...(out[list] ?? [])];
    for (const c of changes) {
      const want = c[side];
      const i = items.findIndex((x) => x.id === c.id);
      if (want == null) {
        if (i >= 0) items.splice(i, 1);
      } else if (i >= 0) items[i] = want;
      else items.push(want);
    }
    out = { ...out, [list]: items };
  }
  return out;
}

/** Two patches in a row as one step (typing a branch's text, then its task following it). */
export function join(first, second) {
  if (!first) return second;
  if (!second) return first;
  const out = {};
  for (const list of new Set([...Object.keys(first), ...Object.keys(second)])) {
    const byId = new Map();
    for (const c of first[list] ?? []) byId.set(c.id, { ...c });
    for (const c of second[list] ?? []) {
      const had = byId.get(c.id);
      byId.set(c.id, had ? { id: c.id, before: had.before, after: c.after } : { ...c });
    }
    const kept = [...byId.values()].filter((c) => !same(c.before, c.after));
    if (kept.length) out[list] = kept;
  }
  return Object.keys(out).length ? out : null;
}

/** The same item, but for when it was saved (a step put back and stamped again). */
export function same(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  const plain = ({ updatedAt: _, ...rest }) => JSON.stringify(rest);
  return plain(a) === plain(b);
}

export class History {
  constructor(limit = 100) {
    this.limit = limit;
    this.past = [];
    this.future = [];
  }

  /** Records a step; a new step clears what could be redone. Returns the step (for a toast's เลิกทำ). */
  push(patch, label = '') {
    if (!patch) return null;
    const step = { patch, label };
    this.past.push(step);
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
    return step;
  }

  /** Adds a patch to the last step (a new topic and its first words). An add undone by Escape leaves no step. */
  merge(patch) {
    const top = this.past.at(-1);
    if (!top) return this.push(patch);
    if (!patch) return top;
    const joined = join(top.patch, patch);
    this.future = [];
    if (!joined) {
      this.past.pop();
      return null;
    }
    top.patch = joined;
    return top;
  }

  /**
   * Whether the items that undo or redo would put back are still as the steps left them. A sync
   * that brought another device's edit of them (or anything else that changed them) makes the
   * steps stale: undoing then would throw that edit away, so the history is cleared instead.
   */
  fits(state) {
    const holds = (step, side) =>
      !step ||
      Object.entries(step.patch).every(([list, changes]) =>
        changes.every((c) => same((state?.[list] ?? []).find((i) => i.id === c.id) ?? null, c[side])),
      );
    return holds(this.past.at(-1), 'after') && holds(this.future.at(-1), 'before');
  }

  clear() {
    this.past = [];
    this.future = [];
  }

  get canUndo() {
    return this.past.length > 0;
  }

  get canRedo() {
    return this.future.length > 0;
  }

  /** → { state, step } or null when there is nothing to undo. */
  undo(state) {
    const step = this.past.pop();
    if (!step) return null;
    this.future.push(step);
    return { state: apply(state, step.patch, 'before'), step };
  }

  redo(state) {
    const step = this.future.pop();
    if (!step) return null;
    this.past.push(step);
    return { state: apply(state, step.patch, 'after'), step };
  }

  /**
   * Undoes one given step (a toast's เลิกทำ): the last one, or an earlier one whose items nothing
   * has changed since (else null: putting them back would undo the later changes as well).
   */
  undoStep(state, step) {
    if (this.past.at(-1) === step) return this.undo(state);
    const i = this.past.indexOf(step);
    if (i < 0) return null;
    const untouched = Object.entries(step.patch).every(([list, changes]) =>
      changes.every((c) => same((state?.[list] ?? []).find((x) => x.id === c.id) ?? null, c.after)),
    );
    if (!untouched) return null;
    this.past.splice(i, 1);
    return { state: apply(state, step.patch, 'before'), step };
  }
}
