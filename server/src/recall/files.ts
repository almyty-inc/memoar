/** The most file names one candidate records. */
export const MOST_FILES = 32;

/**
 * Relative or absolute paths with at least one directory and an extension,
 * in any script. Bare words like "README" are left out: too many false hits.
 */
const PATH = /(?<![\p{L}\p{N}_./-])(?:~?\/)?(?:[\p{L}\p{N}_.@-]+\/)+[\p{L}\p{N}_@-][\p{L}\p{N}_.@-]*\.[\p{L}\p{N}]{1,10}(?![\p{L}\p{N}_/])/gu;

/**
 * The file paths a span mentions, in order of first mention. Tool calls in a
 * passage start with the tool name and its arguments, which is where an edit
 * or a read names its file, so this finds the files a span touched without
 * reading the tool output in full.
 */
export function filesIn(text: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(PATH)) {
    const path = match[0].replace(/[.,;:]+$/u, "");
    if (path.length > 300 || path.includes("://") || seen.has(path)) continue;
    if (/^\d+(?:\.\d+)+$/u.test(path.split("/").at(-1) ?? "")) continue;
    seen.add(path);
    found.push(path);
    if (found.length >= MOST_FILES) break;
  }
  return found;
}
