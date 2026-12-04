// Pull to refresh, iOS style. The gesture's rules are in lib/pull.js; this draws them: the content
// follows the finger on a rubber band, an activity indicator fills in as it goes, a light buzz at the
// threshold, the spinner turns in the gap while the refresh runs, and then everything springs back.
//
// Touch only (a mouse or a keyboard has ⋮ → รีเฟรช). touchstart is passive; a touchmove listener that
// may cancel scrolling is added only for a touch that began with its page at the top, and it cancels
// only once the gesture is a pull, so ordinary scrolling, task swipes and text selection are untouched.
// Only transform and opacity change. With "reduce motion" the content snaps back instead of springing.

import * as P from './lib/pull.js';
import * as Mo from './motion.js';

const TICKS = 12;
const SIZE = 28;

/**
 * @param {object} o
 * @param {(target: Element) => ({ scroller: Element, moving: Element[], top: number } | null)} o.target
 *   where a touch on `target` may pull from: the element that scrolls, what moves with the finger, and
 *   the screen y of the top edge the spinner hangs from (null: no pull here).
 * @param {() => Promise<unknown>} o.refresh
 * @param {(ms?: number) => void} [o.buzz]
 */
export function installPull({ target, refresh, buzz = () => {} }) {
  const ind = document.createElement('div');
  ind.className = 'ptr';
  ind.hidden = true;
  ind.setAttribute('aria-hidden', 'true');
  const lines = Array.from({ length: TICKS }, (_, i) => {
    const a = (i * 360) / TICKS;
    return `<line x1="14" y1="3.5" x2="14" y2="8.5" transform="rotate(${a} 14 14)" opacity="${(1 - (i / TICKS) * 0.8).toFixed(2)}"/>`;
  });
  ind.innerHTML = `<svg viewBox="0 0 ${SIZE} ${SIZE}" width="${SIZE}" height="${SIZE}">${lines.join('')}</svg>`;
  document.body.append(ind);
  const ticks = [...ind.querySelectorAll('line')];

  const pull = P.createPull();
  let g = null; // the touch being followed: { scroller, moving, top, id }
  let listening = false;

  const scrollTop = (el) => (el === document.scrollingElement ? window.scrollY : el.scrollTop);
  const hasSelection = () => {
    const s = document.getSelection?.();
    return !!s && !s.isCollapsed && s.type === 'Range';
  };

  function listen(on) {
    if (on === listening) return;
    listening = on;
    if (on) document.addEventListener('touchmove', onMove, { passive: false });
    else document.removeEventListener('touchmove', onMove, { passive: false });
  }

  /** Where the content and the spinner are for a given offset (no animation). */
  function place(offset, { spinning = false } = {}) {
    for (const el of g.moving) el.style.transform = offset ? `translate3d(0, ${offset.toFixed(1)}px, 0)` : '';
    ind.style.top = `${g.top - SIZE / 2}px`;
    ind.style.left = `${g.left}px`;
    // the spinner sits in the middle of the gap the content leaves, a little smaller until armed
    const k = spinning ? 1 : 0.7 + 0.3 * P.progress(offset);
    ind.style.transform = `translate(-50%, ${(offset / 2).toFixed(1)}px) scale(${k.toFixed(3)})`;
    ind.style.opacity = spinning ? '1' : String(Math.min(1, P.progress(offset) * 1.4).toFixed(2));
    const shown = spinning ? TICKS : Math.round(P.progress(offset) * TICKS);
    ticks.forEach((t, i) => (t.style.visibility = i < shown ? '' : 'hidden'));
  }

  function onStart(e) {
    if (e.touches.length !== 1) {
      if (g) drop();
      return;
    }
    if (pull.phase === 'refreshing') return;
    const ctx = target(e.target);
    if (!ctx || scrollTop(ctx.scroller) > 0 || hasSelection()) return;
    const r = ctx.scroller === document.scrollingElement ? { left: 0, width: innerWidth } : ctx.scroller.getBoundingClientRect();
    g = { ...ctx, left: r.left + r.width / 2, id: e.touches[0].identifier };
    pull.start(e.touches[0].clientX, e.touches[0].clientY);
    listen(true);
  }

  function onMove(e) {
    if (!g) return listen(false);
    if (e.touches.length !== 1) return drop();
    const t = e.touches[0];
    const was = pull.phase;
    const r = pull.move(t.clientX, t.clientY);
    if (r.phase === 'idle') {
      g = null;
      return listen(false);
    }
    if (r.phase === 'pending') return;
    if (was === 'pending') {
      // the moment it became a pull: still at the top, nothing selected, nothing opened meanwhile?
      if (scrollTop(g.scroller) > 0 || hasSelection() || document.querySelector('dialog[open]')) {
        pull.cancel();
        g = null;
        return listen(false);
      }
      for (const el of g.moving) el.getAnimations?.().forEach((a) => a.cancel());
      ind.getAnimations?.().forEach((a) => a.cancel());
      ind.classList.remove('spin');
      ind.hidden = false;
    }
    if (e.cancelable) e.preventDefault(); // the page itself stays put (and Chrome's own pull-to-reload too)
    place(r.offset);
    if (r.crossed === 'armed') buzz(8);
  }

  function onEnd(e) {
    if (!g || [...e.touches].some((t) => t.identifier === g.id)) return;
    const from = pull.offset;
    const res = pull.end();
    listen(false);
    if (res === 'refresh') run(from);
    else if (res === 'cancel') settle(from);
    else g = null;
  }

  /** A second finger, a cancelled touch: spring back. */
  function drop() {
    const from = pull.offset;
    const shown = pull.cancel();
    listen(false);
    if (shown) settle(from);
    else g = null;
  }

  /** Held open at HOLD with the spinner turning while refresh() runs, then back. */
  function run(from) {
    place(P.HOLD, { spinning: true });
    ind.classList.add('spin');
    const ease = Mo.curve('pop');
    for (const el of g.moving) Mo.play(el, [{ transform: `translate3d(0, ${from}px, 0)` }, { transform: `translate3d(0, ${P.HOLD}px, 0)` }], { duration: ease.ms, easing: ease.easing });
    buzz(6);
    const ctx = g;
    Promise.resolve()
      .then(refresh)
      .catch(() => {})
      .finally(() => {
        pull.done();
        if (g === ctx) settle(P.HOLD);
      });
  }

  /** Springs from `from` back to rest and hides the spinner. */
  function settle(from) {
    const ctx = g;
    g = null;
    if (!ctx) return;
    for (const el of ctx.moving) {
      el.style.transform = '';
      Mo.play(el, [{ transform: `translate3d(0, ${from}px, 0)` }, { transform: 'translate3d(0, 0, 0)' }], { curve: 'sheet' });
    }
    const start = getComputedStyle(ind).transform;
    const a = Mo.play(ind, [{ opacity: ind.style.opacity || 1, transform: start }, { opacity: 0, transform: 'translate(-50%, 0) scale(.6)' }], { duration: 260, easing: 'cubic-bezier(.4, 0, .2, 1)', fill: 'forwards' });
    const hide = () => {
      if (g) return; // a new pull took it over
      ind.hidden = true;
      ind.classList.remove('spin');
      a?.cancel();
    };
    if (a) a.finished.then(hide, () => {});
    else hide();
  }

  document.addEventListener('touchstart', onStart, { passive: true });
  document.addEventListener('touchend', onEnd, { passive: true });
  document.addEventListener('touchcancel', (e) => g && onEnd(e), { passive: true });
  // the app went to the background mid-pull
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && g && pull.phase !== 'refreshing' && drop());

  return {
    /** The spinner alone at `ctx` (⋮ → รีเฟรช): turns while `work` runs; the content does not move. */
    spin(ctx, work) {
      if (g || pull.phase !== 'idle' || !ctx) return Promise.resolve(work).catch(() => {});
      const r = ctx.scroller === document.scrollingElement ? { left: 0, width: innerWidth } : ctx.scroller.getBoundingClientRect();
      g = { ...ctx, moving: [], left: r.left + r.width / 2, id: -1 };
      pull.start(0, 0);
      pull.move(0, 1e4);
      pull.end();
      ind.hidden = false;
      place(P.HOLD, { spinning: true });
      ind.classList.add('spin');
      Mo.play(ind, [{ opacity: 0, transform: `translate(-50%, ${P.HOLD / 2}px) scale(.6)` }, { opacity: 1, transform: `translate(-50%, ${P.HOLD / 2}px) scale(1)` }], { curve: 'pop' });
      const ctxNow = g;
      return Promise.resolve(work)
        .catch(() => {})
        .finally(() => {
          pull.done();
          if (g === ctxNow) settle(P.HOLD);
        });
    },
  };
}
