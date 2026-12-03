// Fields this version does not know, kept as they are.
//
// Every list in the sync file is read through a sanitizer that rebuilds each item from the
// fields it knows. Versions before this one dropped everything else and wrote the file back
// without it, so a field added later was lost as soon as an older device synced. From this
// version on the unknown fields ride along untouched, and later versions can add fields safely
// (once every device runs at least this version: the Android app does not update itself).

const SAFE_KEY = /^[A-Za-z_$][\w$-]{0,63}$/;
const RESERVED = new Set(['__proto__', 'constructor', 'prototype']);

/** The fields of `item` that are not in `known` (a Set), JSON values only. */
export function unknownFields(item, known) {
  const out = {};
  if (!item || typeof item !== 'object' || Array.isArray(item)) return out;
  for (const [k, v] of Object.entries(item)) {
    if (known.has(k) || RESERVED.has(k) || !SAFE_KEY.test(k)) continue;
    if (v === undefined || typeof v === 'function' || typeof v === 'symbol' || typeof v === 'bigint') continue;
    if (typeof v === 'number' && !Number.isFinite(v)) continue;
    out[k] = v;
  }
  return out;
}
