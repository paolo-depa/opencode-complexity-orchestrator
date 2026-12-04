// One tiny, pure helper for output safety. No imports, no I/O: the renderers and the config parser both use it
// so a stored or user-supplied string can never carry a terminal control sequence, a bidi override or an
// invisible formatting character into chat output. Every replaced character becomes a single `?`, so a reader
// sees that something was there instead of the text being silently mangled.

/**
 * C0 controls (NUL, BEL, ESC, tabs, line breaks, ...), DEL, C1 controls, the line and paragraph separators
 * (U+2028, U+2029), and the bidi and invisible formatting controls (U+061C, U+200B-U+200F, U+202A-U+202E,
 * U+2060-U+2064, U+2066-U+2069, U+FEFF).
 */
const UNPRINTABLE = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g

/**
 * Replaces every control, separator or formatting character with a single `?`. It keeps nothing, not even line
 * breaks: callers that want line structure must handle it before calling this.
 */
export function printable(text: string): string {
  return text.replace(UNPRINTABLE, "?")
}
