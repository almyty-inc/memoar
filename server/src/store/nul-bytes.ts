/**
 * Postgres cannot store a NUL. Neither a text column nor jsonb will take the
 * character U+0000, and the refusal — `unsupported Unicode escape sequence` —
 * fails the whole statement, which failed the whole save.
 *
 * Three real transcripts in the archive, 253 MB between them, died exactly
 * there, having got past every other fix on the branch that introduced this. A
 * tool that prints a binary file puts a NUL into its output, and the transcript
 * records the output faithfully. One stray byte in one tool result lost every
 * turn in the session.
 *
 * The replacement is U+FFFD rather than nothing, so the text still shows that
 * something was there. It walks the whole session instead of a list of columns,
 * because NULs arrive in block text, tool data, ext payloads and titles alike,
 * and a list of columns is exactly what a new field would be missing from.
 *
 * Shared by both stores. Only Postgres needs it to avoid an error, but the
 * in-memory store is what the contract suite holds it to, and a store that kept
 * the NUL would hand tests a byte production never returns.
 */

// Built from character codes, not written as escapes: a literal NUL in a
// source file is invisible, makes grep call the file binary, and is exactly the
// kind of byte this function exists to keep out of storage. Writing it as an
// escape put a literal one into the file the first time.
const NUL = String.fromCharCode(0);
const REPLACEMENT = String.fromCharCode(0xfffd);

/**
 * The value with every NUL replaced. What holds no NUL is returned as it is,
 * not copied: a session of half a gigabyte was copied whole on every save to
 * replace a byte that is almost never there.
 */
export function withoutNulBytes<T>(value: T): T {
  if (typeof value === "string") return (value.includes(NUL) ? value.replaceAll(NUL, REPLACEMENT) : value) as T;
  if (Array.isArray(value)) {
    const items = value as unknown[];
    let out: unknown[] | null = null;
    for (let index = 0; index < items.length; index += 1) {
      const item = withoutNulBytes(items[index]);
      if (item !== items[index]) (out ??= items.slice())[index] = item;
    }
    return (out ?? value) as T;
  }
  if (value !== null && typeof value === "object") {
    let out: Record<string, unknown> | null = null;
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      const cleanKey = withoutNulBytes(key);
      const cleanItem = withoutNulBytes(item);
      if (cleanKey === key && cleanItem === item) continue;
      out ??= { ...(value as Record<string, unknown>) };
      if (cleanKey !== key) delete out[key];
      out[cleanKey] = cleanItem;
    }
    return (out ?? value) as T;
  }
  return value;
}