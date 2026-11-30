/* What a reader has decided about the workspace, kept on this device.

   Preferences live in localStorage rather than on the account because they are
   about this screen: how wide the pages are, whether a timestamp moves the
   player. Nothing here is worth a round trip, and nothing here is worth losing
   because the network was slow. */

export const PREF_KEYS = {
  split: 'cm.chat.split',
  seek: 'cm.chat.seek',
  pane: 'cm.chat.pane',
}

export function readNumber(key, fallback, min, max) {
  // getItem returns null when nothing is stored, and Number(null) is 0, which is
  // finite: a missing preference read as "the smallest allowed value" and then
  // got written back, so every new reader opened the narrow pane.
  const stored = window.localStorage.getItem(key)
  if (stored === null || stored === '') return fallback
  const raw = Number(stored)
  if (!Number.isFinite(raw)) return fallback
  return Math.min(max, Math.max(min, raw))
}

export function readFlag(key, fallback) {
  const raw = window.localStorage.getItem(key)
  if (raw === null) return fallback
  return raw !== '0'
}

export function writePref(key, value) {
  try {
    window.localStorage.setItem(key, String(value))
  } catch {
    // A browser in private mode can refuse to store. The choice still holds for
    // this session, which is what the reader asked for.
  }
}
