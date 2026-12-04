// Motion: springs like Apple's, FLIP for lists that change, and small helpers. Plain Web Animations
// (no library); only transform and opacity move, and everything is visual only: the state and the
// DOM are already final when an animation starts, so a tap, an undo or fast typing never waits for
// one. With "reduce motion" on, nothing moves.
//
// Keyed elements carry data-flip="<key>". flip(update) measures them, runs update() (a redraw),
// measures again and plays the difference: moved items glide, new ones grow in, removed ones fade
// out where they were, an item that became .done plays its tick (.just-done in styles.css).

/** A damped spring's position at time t (seconds), from 0 to 1 (SwiftUI's response/damping). */
export function spring(t, response = 0.42, damping = 0.86) {
  if (t <= 0) return 0;
  const w0 = (2 * Math.PI) / response;
  if (damping >= 1) return 1 - Math.exp(-w0 * t) * (1 + w0 * t);
  const wd = w0 * Math.sqrt(1 - damping * damping);
  return 1 - Math.exp(-damping * w0 * t) * (Math.cos(wd * t) + ((damping * w0) / wd) * Math.sin(wd * t));
}

/** How long a spring takes to settle (within 0.2 %), in ms. */
export function settleMs(response = 0.42, damping = 0.86) {
  let last = 0;
  for (let t = 0; t < 3; t += 0.005) if (Math.abs(1 - spring(t, response, damping)) > 0.002) last = t;
  return Math.round((last + 0.01) * 1000);
}

/** A spring as a CSS linear() easing over `ms`. */
export function springEasing(response = 0.42, damping = 0.86, points = 28) {
  const ms = settleMs(response, damping);
  const out = [];
  for (let i = 0; i <= points; i++) out.push(i === points ? 1 : +spring((i / points) * (ms / 1000), response, damping).toFixed(3));
  return { easing: `linear(${out.join(', ')})`, ms };
}

const hasLinear = () => typeof CSS !== 'undefined' && CSS.supports?.('animation-timing-function', 'linear(0, 1)');
const curves = new Map();

/** Named springs: 'move' (glides, no visible bounce), 'pop' (a little bounce), 'sheet' (no bounce). */
export function curve(name = 'move') {
  if (curves.has(name)) return curves.get(name);
  const [response, damping, fallback] =
    name === 'pop' ? [0.45, 0.68, 'cubic-bezier(.34, 1.4, .64, 1)'] : name === 'sheet' ? [0.5, 0.9, 'cubic-bezier(.22, .25, 0, 1)'] : [0.42, 0.86, 'cubic-bezier(.22, .25, 0, 1)'];
  const s = springEasing(response, damping);
  const c = hasLinear() ? s : { easing: fallback, ms: Math.min(s.ms, 520) };
  curves.set(name, c);
  return c;
}

/** The person asked for less motion (or the page is not on screen). */
export const calm = () =>
  typeof matchMedia === 'undefined' || matchMedia('(prefers-reduced-motion: reduce)').matches || (typeof document !== 'undefined' && document.visibilityState !== 'visible');

/** el.animate that never throws (an old WebView) and is skipped when motion is reduced. */
export function play(el, frames, { curve: name = 'move', duration, easing, ...opts } = {}) {
  if (!el?.animate || calm()) return null;
  const c = curve(name);
  try {
    return el.animate(frames, { duration: duration ?? c.ms, easing: easing ?? c.easing, ...opts });
  } catch {
    return null;
  }
}

// ---- FLIP ------------------------------------------------------------------------------------

const onScreen = (r, pad = 60) => r.bottom > -pad && r.top < innerHeight + pad && r.right > -pad && r.left < innerWidth + pad;

function snapshot(root) {
  const out = new Map();
  for (const el of root.querySelectorAll('[data-flip]')) {
    const key = el.getAttribute('data-flip');
    if (out.has(key)) continue;
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) continue; // in a hidden view
    const host = el.parentElement?.closest('[data-flip]')?.getAttribute('data-flip') ?? null;
    out.set(key, { el, r, host, done: el.classList.contains('done'), box: el.closest('.col, dialog') });
  }
  return out;
}

let running = 0;
function busy(anim) {
  if (!anim) return;
  if (!running++) document.documentElement.classList.add('flipping');
  const end = () => !--running && document.documentElement.classList.remove('flipping');
  anim.finished.then(end, end);
}

/** A removed item fades out where it was (its old element, lifted out of the page flow). */
function fadeOut(b) {
  const g = b.el;
  if (g.isConnected || !onScreen(b.r, 0)) return;
  g.removeAttribute('data-flip');
  for (const k of g.querySelectorAll('[data-flip]')) k.removeAttribute('data-flip');
  g.removeAttribute('id');
  g.setAttribute('aria-hidden', 'true');
  g.inert = true;
  g.classList.add('flip-ghost');
  Object.assign(g.style, { position: 'fixed', left: `${b.r.left}px`, top: `${b.r.top}px`, width: `${b.r.width}px`, height: `${b.r.height}px`, margin: '0', zIndex: '40', pointerEvents: 'none', listStyle: 'none' });
  const layer = b.box?.closest?.('dialog');
  (layer?.isConnected && layer.open ? layer : document.body).append(g);
  const a = play(g, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.94)' }], { duration: 220, easing: 'cubic-bezier(.4, 0, 1, 1)', fill: 'forwards' });
  if (!a) return g.remove();
  a.finished.then(() => g.remove(), () => g.remove());
}

/** A new item grows in. */
export function growIn(el, { from = 'scale(.94) translateY(-6px)' } = {}) {
  busy(play(el, [{ opacity: 0, transform: from }, { opacity: 1, transform: 'none' }], { curve: 'pop' }));
}

function mark(el, cls) {
  el.classList.add(cls);
  setTimeout(() => el.classList.remove(cls), 900);
}

/**
 * Runs update() (a redraw) and animates what it changed among the [data-flip] elements under
 * `root`. Returns whatever update() returns. `enter`/`exit`: animate added and removed items.
 */
export function flip(update, { root = document, enter = true, exit = true } = {}) {
  if (calm() || !root.querySelectorAll) return update();
  const before = snapshot(root);
  const result = update();
  if (!before.size) return result;
  const after = snapshot(root);
  for (const [key, a] of after) {
    const b = before.get(key);
    if (!b) {
      if (enter && onScreen(a.r, 0) && !(a.host && !before.has(a.host))) growIn(a.el);
      continue;
    }
    if (b.el === a.el) continue; // not redrawn
    if (a.done && !b.done) mark(a.el, 'just-done');
    else if (!a.done && b.done) mark(a.el, 'just-undone');
    let dx = b.r.left - a.r.left;
    let dy = b.r.top - a.r.top;
    // inside a keyed box (an item on a card): only its move within the box
    if (a.host && a.host === b.host && after.has(a.host) && before.has(a.host)) {
      dx -= before.get(a.host).r.left - after.get(a.host).r.left;
      dy -= before.get(a.host).r.top - after.get(a.host).r.top;
    }
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
    if (!onScreen(a.r) && !onScreen(b.r)) continue;
    if (a.box !== b.box || a.host !== b.host) {
      // into another column or sheet: a scrolling box would clip a glide, so fade across
      if (exit) fadeOut(b);
      if (enter && onScreen(a.r, 0)) growIn(a.el);
      continue;
    }
    busy(play(a.el, [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }]));
  }
  // removed: fades where it was (an item inside a box only while the box stays, and only a task row,
  // whose look does not depend on the box)
  if (exit) for (const [key, b] of before) if (!after.has(key) && (!b.host || (after.has(b.host) && b.el.classList.contains('task')))) fadeOut(b);
  return result;
}

// ---- small things ---------------------------------------------------------------------------

/** A quick bounce on something that just received an item (a tab, a count). */
export function bounce(el) {
  play(el, [{ transform: 'scale(1)' }, { transform: 'scale(1.18)', offset: 0.3 }, { transform: 'scale(1)' }], { curve: 'pop' });
}

/** Text that was just filed lifts off where it was typed and fades (the composer after Enter). */
export function liftOff(text, rect) {
  if (calm() || !text || !rect?.width) return;
  const g = document.createElement('div');
  g.className = 'lift-off';
  g.textContent = text;
  g.setAttribute('aria-hidden', 'true');
  Object.assign(g.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
  document.body.append(g);
  const a = play(g, [
    { opacity: 1, transform: 'none' },
    { opacity: 0, transform: 'translateY(-34px) scale(.94)' },
  ], { duration: 420, easing: 'cubic-bezier(.3, 0, .2, 1)', fill: 'forwards' });
  if (!a) return g.remove();
  a.finished.then(() => g.remove(), () => g.remove());
}

let lastPoint = null;

/**
 * Wires the page-wide bits: :active on iOS (it needs a touch listener), and pop-over menus that
 * grow from the point that opened them.
 */
export function install() {
  document.addEventListener('touchstart', () => {}, { passive: true });
  document.addEventListener('pointerdown', (e) => (lastPoint = { x: e.clientX, y: e.clientY, at: performance.now() }), { capture: true, passive: true });
  const proto = globalThis.HTMLDialogElement?.prototype;
  if (!proto?.showModal) return;
  for (const name of ['showModal', 'show']) {
    const real = proto[name];
    proto[name] = function (...args) {
      const out = real.apply(this, args);
      try {
        if (this.classList.contains('popover') && lastPoint && performance.now() - lastPoint.at < 1500) {
          const x = Math.min(Math.max(lastPoint.x - this.offsetLeft, 0), this.offsetWidth);
          const y = Math.min(Math.max(lastPoint.y - this.offsetTop, 0), this.offsetHeight);
          this.style.transformOrigin = `${x}px ${y}px`;
        }
      } catch {
        // measuring failed: it grows from its corner
      }
      return out;
    };
  }
}
