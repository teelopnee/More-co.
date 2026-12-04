// Ticks that can be taken back, like Apple Reminders: a ticked item stays where it was, shown as
// done, for a moment (HOLD_MS). Tapping it again in that time unticks it before it moves away.
// A repeating task moves on to its next date when ticked, so unticking it puts back the task exactly
// as it was (day, streak, snooze), not "tick again". Pure functions; the timer lives in app.js.

import { toggleDone } from './store.js';

/** How long a ticked item stays in place (Reminders waits about this long before it reorders). */
export const HOLD_MS = 1800;

/**
 * Ticks (or unticks) a task. `before` is the task as it was when this was a tick (open → done), so
 * the tick can be taken back exactly; null for an untick or a task that is not there.
 */
export function tickTask(state, id, now = Date.now()) {
  const before = state.tasks.find((t) => t.id === id) ?? null;
  if (!before) return { state, before: null };
  return { state: toggleDone(state, id, now), before: before.done ? null : before };
}

/** Takes a tick back: the task is put back exactly as `before` (if it is still there). */
export function untickTask(state, before) {
  if (!before || !state.tasks.some((t) => t.id === before.id)) return state;
  return { ...state, tasks: state.tasks.map((t) => (t.id === before.id ? before : t)) };
}

/**
 * The tasks as the screen shows them while ticks are held: a held task is drawn as it was before
 * (same day, same place in its list) but ticked. `held` maps task id → { before, after }: a hold
 * only counts while the task is still the one the tick made (`after`); changed since (an edit, a
 * sync, an undo), it shows as it now is.
 */
export function heldTasks(tasks, held) {
  if (!held?.size) return tasks;
  return tasks.map((t) => {
    const h = held.get(t.id);
    return h && h.after === t ? { ...h.before, held: true } : t;
  });
}

/** Done as far as the screen is concerned (a held tick shows done). */
export const shownDone = (t) => !!(t?.done || t?.held);

/** Still to do (a held tick is not: it only waits to move away). */
export const openTasks = (list) => list.filter((t) => !t.done && !t.held);

/**
 * A checklist's items split into the open ones and the ticked ones. Ticked items whose key is in
 * `keep` stay among the open ones, in their place. `keyOf(item, index)` names an item.
 */
export function splitItems(items, keep, keyOf = (_, i) => i) {
  const open = [];
  const done = [];
  items.forEach((it, i) => (!it.done || keep?.has(keyOf(it, i)) ? open : done).push(it));
  return { open, done };
}
