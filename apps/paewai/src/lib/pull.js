// Pull to refresh, the gesture itself (no DOM): how far the content follows the finger and when a
// release means "refresh". src/pullrefresh.js feeds it touch points and draws what it says.
//
// Phases: idle → pending (a finger is down at the top; which way it goes is not known yet) →
// pulling (down, under the threshold) ⇄ armed (past it: letting go refreshes) → refreshing → idle.
// A finger that first goes sideways (a task swipe) or up (scrolling) leaves it to the page.

export const THRESHOLD = 70; // px the content has moved when a release refreshes (iOS: about this)
export const HOLD = 56; // px the content waits at while the refresh runs, the spinner in the gap
export const LIMIT = 170; // px it can never pass, however far the finger goes
export const SLOP = 10; // px of finger travel before a direction is decided

/**
 * Rubber band: follows the finger 1:1 at first, then gives less and less, never past `limit`.
 * (An exponential ease, so the very first pixels do not feel sticky.)
 */
export function rubber(dy, limit = LIMIT) {
  if (!(dy > 0)) return 0;
  return limit * (1 - Math.exp(-dy / limit));
}

/** How far the finger has to travel for the content to move `offset` px (rubber's inverse). */
export function fingerFor(offset, limit = LIMIT) {
  if (!(offset > 0)) return 0;
  if (offset >= limit) return Infinity;
  return -limit * Math.log(1 - offset / limit);
}

/** Share of the spinner to draw while pulling, 0…1 (full at the threshold). */
export const progress = (offset, threshold = THRESHOLD) => Math.max(0, Math.min(1, offset / threshold));

export function createPull({ threshold = THRESHOLD, limit = LIMIT, slop = SLOP } = {}) {
  let phase = 'idle';
  let x0 = 0;
  let y0 = 0;
  let offset = 0;

  return {
    get phase() {
      return phase;
    },
    get offset() {
      return offset;
    },
    /** A finger went down where a pull may start. False while a refresh is still running. */
    start(x, y) {
      if (phase === 'refreshing') return false;
      phase = 'pending';
      x0 = x;
      y0 = y;
      offset = 0;
      return true;
    },
    /**
     * The finger moved. `crossed` is 'armed' at the moment the threshold is passed (buzz then) and
     * 'disarmed' when it goes back under it.
     */
    move(x, y) {
      let crossed = null;
      if (phase === 'pending') {
        const dx = x - x0;
        const dy = y - y0;
        if (dy > slop && dy > Math.abs(dx) * 1.2) {
          phase = 'pulling';
          y0 += slop; // the content starts moving from where the decision was made, without a jump
        } else if (Math.max(Math.abs(dx), Math.abs(dy)) > slop) phase = 'idle'; // sideways, up or diagonal
      }
      if (phase === 'pulling' || phase === 'armed') {
        offset = rubber(y - y0, limit);
        const armed = offset >= threshold;
        if (armed && phase === 'pulling') crossed = 'armed';
        if (!armed && phase === 'armed') crossed = 'disarmed';
        phase = armed ? 'armed' : 'pulling';
      }
      return { phase, offset, crossed };
    },
    /** The finger lifted: 'refresh' (it was armed), 'cancel' (spring back) or 'none'. */
    end() {
      if (phase === 'armed') {
        phase = 'refreshing';
        offset = HOLD;
        return 'refresh';
      }
      const shown = phase === 'pulling';
      if (phase !== 'refreshing') {
        phase = 'idle';
        offset = 0;
      }
      return shown ? 'cancel' : 'none';
    },
    /** A second finger, a dialog, the page scrolled: drop the gesture (not a running refresh). */
    cancel() {
      if (phase === 'refreshing') return false;
      const shown = phase === 'pulling' || phase === 'armed';
      phase = 'idle';
      offset = 0;
      return shown;
    },
    /** The refresh finished. */
    done() {
      if (phase === 'refreshing') {
        phase = 'idle';
        offset = 0;
      }
    },
  };
}
