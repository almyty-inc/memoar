/**
 * Which project a folder belongs to, and what to call it.
 *
 * People name a project by its repository folder: "memoar", "finokay". The
 * last part of the path is usually that name. Where it is not, the folder is
 * read for what it is: a worktree an agent made belongs to its repository, a
 * `src` or `web` belongs to the folder above, a folder named after a sentence
 * is an agent's task folder, a temporary folder is temporary. Each project has
 * a key, the folder that stands for it, so worktrees and subfolders of one
 * repository are one project.
 *
 * The reader can rename a project, fold other folders into it, or hide it.
 * Those overrides come from the archive and are applied here, so every screen
 * that names a project names it the same way. `projectOf` is the one function
 * a screen needs.
 */

/**
 * Workspace paths the server gives a session whose source records none.
 * `/memoar/imports` is what uploads were given before, and old sessions keep it.
 */
const NO_PROJECT_PATHS = new Set(['/memoar/no-workspace', '/memoar/imports']);

export const NO_PROJECT_LABEL = 'No project';
export const NO_PROJECT_KEY = 'none';

/** Folder names that are a part of a project, never a project. */
const GENERIC = new Set([
  'app', 'apps', 'backend', 'client', 'code', 'dev', 'frontend', 'lib', 'packages', 'project', 'projects',
  'repo', 'repos', 'server', 'src', 'web', 'work', 'workspace', 'workspaces',
]);

/** Folder names after which a Claude Code encoded path names the project. */
const ENCODED_ROOTS = ['-workspace-', '-projects-', '-code-', '-repos-', '-src-', '-dev-', '-git-', '-documents-', '-desktop-'];

export interface ProjectOverride {
  key: string;
  displayName?: string;
  aliases: string[];
  hidden: boolean;
}

export interface Project {
  /** The folder that stands for the project. Stable, and what overrides name. */
  key: string;
  /** What to call it: the reader's name for it, or the detected one. */
  name: string;
  /** The name memoar worked out from the folder, shown beside a renamed one. */
  detectedName: string;
  /** The subfolder or worktree within the project, when the path is one. */
  context?: string;
  /** The whole path, for a tooltip, or "No project". */
  path: string;
  hidden: boolean;
}

let overrides = new Map<string, ProjectOverride>();
let aliasOf = new Map<string, string>();

/** The archive's project settings. Every later `projectOf` applies them. */
export function setProjectOverrides(list: readonly ProjectOverride[]): void {
  overrides = new Map(list.map((item) => [item.key, item]));
  aliasOf = new Map();
  for (const item of list) for (const alias of item.aliases) aliasOf.set(normalise(alias), item.key);
}

let encodedHome = new Map<string, string>();

/**
 * The folders the archive knows by their real path. A Claude Code folder
 * whose encoded name is one of them, `-workspace-app` for `/workspace/app`,
 * then belongs to that folder's project rather than to a second one.
 */
export function setKnownWorkspaces(paths: Iterable<string>): void {
  encodedHome = new Map();
  for (const path of paths) {
    if (isNoProject(path)) continue;
    const key = detectProject(path).key;
    if (!encodedDirOf(key)) encodedHome.set(claudeProjectDirName(normalise(path)), key);
  }
}

export function projectOverride(key: string): ProjectOverride | undefined {
  return overrides.get(key);
}

export function isNoProject(workspace: string): boolean {
  return workspace.trim() === '' || NO_PROJECT_PATHS.has(workspace);
}

function normalise(path: string): string {
  return path.replace(/\\/gu, '/').replace(/\/+$/u, '') || '/';
}

function segmentsOf(path: string): string[] {
  return normalise(path).split('/').filter(Boolean);
}

function join(segments: readonly string[], absolute: boolean): string {
  return `${absolute ? '/' : ''}${segments.join('/')}`;
}

/** A folder named after a sentence rather than a project. */
function slugLike(name: string): boolean {
  return name.split(/[-_ ]/u).filter(Boolean).length >= 4 || name.length > 32;
}

function decodeClaudeDir(name: string): string {
  const lower = name.toLocaleLowerCase();
  for (const root of ENCODED_ROOTS) {
    const at = lower.lastIndexOf(root);
    if (at >= 0 && at + root.length < name.length) return name.slice(at + root.length);
  }
  return name.split('-').filter(Boolean).at(-1) ?? name;
}

/** A folder Claude Code names after a path, `-workspace-memoar`. */
function isEncodedDir(segment: string): boolean {
  return segment.length > 1 && segment.startsWith('-');
}

/**
 * A folder name a reader can recognise. An encoded Claude Code folder is
 * decoded to the folder it stands for, so "-workspace-session-1" reads
 * "session-1". Every other name is kept as it is.
 */
export function readableFolder(segment: string): string {
  return isEncodedDir(segment) ? decodeClaudeDir(segment) : segment;
}

/** The encoded Claude Code folder a project key ends in, if it does. */
export function encodedDirOf(key: string): string | null {
  const leaf = segmentsOf(key).at(-1);
  return leaf && isEncodedDir(leaf) ? leaf : null;
}

interface Detected { key: string; name: string; context?: string }

/** The project a folder belongs to, from the path alone. */
export function detectProject(workspace: string): Detected {
  if (isNoProject(workspace)) return { key: NO_PROJECT_KEY, name: NO_PROJECT_LABEL };
  const path = normalise(workspace);
  const absolute = path.startsWith('/');
  const segments = segmentsOf(path);
  const leaf = segments.at(-1) ?? path;
  const lowerFirst = segments[0]?.toLocaleLowerCase();
  if (segments.length <= 2 && (lowerFirst === 'users' || lowerFirst === 'home')) return { key: path, name: 'Home folder' };
  if (lowerFirst === 'tmp' || (lowerFirst === 'private' && segments[1] === 'var') || (lowerFirst === 'var' && segments[1] === 'folders') || lowerFirst === 'temp') {
    return { key: '/tmp', name: 'Temporary folders', context: leaf };
  }
  // An agent's worktree belongs to the repository that holds `worktrees`.
  const worktrees = segments.indexOf('worktrees');
  if (worktrees > 0) {
    const repoIndex = segments[worktrees - 1]?.startsWith('.') ? worktrees - 2 : worktrees - 1;
    const repo = segments[repoIndex];
    const tree = segments[worktrees + 1];
    if (repo) return { key: join(segments.slice(0, repoIndex + 1), absolute), name: repo, ...(tree ? { context: `worktree ${tree}` } : {}) };
  }
  // Claude Code files sessions under the path with every slash made a dash.
  // That folder is the project, whatever sits inside it, such as a session
  // file named by its id.
  const encoded = segments.findLastIndex(isEncodedDir);
  if (encoded >= 0) return { key: join(segments.slice(0, encoded + 1), absolute), name: decodeClaudeDir(segments[encoded]!) };
  const parent = segments.at(-2);
  if (parent && GENERIC.has(leaf.toLocaleLowerCase())) return { key: join(segments.slice(0, -1), absolute), name: parent, context: leaf };
  if (slugLike(leaf)) {
    // Agent task folders, named after the request: one project per folder
    // that holds them, so a hundred tasks are not a hundred projects.
    const holder = join(segments.slice(0, -1), absolute) || '/';
    return { key: `${holder}/*`, name: 'Agent tasks', ...(parent ? { context: parent } : {}) };
  }
  return { key: path, name: leaf };
}

/** The project for a folder, with the reader's overrides applied. */
export function projectOf(workspace: string): Project {
  const detected = detectProject(workspace);
  const path = isNoProject(workspace) ? NO_PROJECT_LABEL : workspace;
  const encoded = encodedDirOf(detected.key);
  const home = encoded ? encodedHome.get(encoded) : undefined;
  const merged = aliasOf.get(normalise(workspace)) ?? aliasOf.get(detected.key) ?? (home ? aliasOf.get(home) ?? home : undefined);
  const key = merged ?? detected.key;
  const override = overrides.get(key);
  const detectedName = merged ? detectProject(key).name : detected.name;
  return {
    key,
    name: override?.displayName ?? detectedName,
    detectedName,
    ...(detected.context && !merged ? { context: detected.context } : {}),
    path,
    hidden: override?.hidden ?? false,
  };
}

/** The project's name with its context, for one line: "memoar", "memoar / web". */
export function projectName(workspace: string): string {
  const project = projectOf(workspace);
  return displayFolder(project.context ? `${project.name} / ${project.context}` : project.name);
}

/** A previously masked home still has its original relative folder names.
 * Keep raw paths as keys for filtering, routing and edits. */
export function displayFolder(path: string): string {
  return path.replaceAll(/\/(?:home|Users)\/\[REDACTED_USER\](?=\/|\)|$)/gu, '~')
    .replaceAll(/(?:[A-Za-z]:)?\\Users\\\[REDACTED_USER\](?=\\|\)|$)/gu, '~')
    .replaceAll(/\[REDACTED_USER\]/gu, '~')
    .replaceAll(/\[REDACTED_(?:PROJECT|FOLDER)\]/gu, '…');
}

/** The full path for a tooltip, or "No project" in place of the placeholder. */
export function projectPath(workspace: string): string {
  return displayFolder(projectOf(workspace).path);
}

/** The older names, for screens written against `workspace.ts`. */
export { isNoProject as isNoWorkspace, projectPath as workspaceLabel };

/**
 * The folder name Claude Code gives a project under `~/.claude/projects`:
 * the absolute path with every character that is not a letter or a digit
 * turned into a dash. `/Users/ada/work/memoar` becomes `-Users-ada-work-memoar`.
 */
export function claudeProjectDirName(workspace: string): string {
  return workspace.replace(/[^a-zA-Z0-9]/gu, '-');
}

/** A file inside a Claude Code project's memory folder, taken apart. */
export interface ClaudeMemoryLocation {
  /** The folder's path, `.../.claude/projects/<dir>/memory`. */
  folder: string;
  /** The encoded project directory name. */
  projectDir: string;
  /** The file's name inside the folder, such as `MEMORY.md`. */
  file: string;
}

export function claudeMemoryLocation(path: string): ClaudeMemoryLocation | null {
  const match = /^(.*[\\/]\.claude[\\/]projects[\\/]([^\\/]+)[\\/]memory)[\\/]([^\\/]+\.md)$/u.exec(path);
  if (!match) return null;
  return { folder: match[1]!, projectDir: match[2]!, file: match[3]! };
}

/**
 * The project a Claude Code project directory belongs to.
 *
 * The encoding loses information (a dash in a folder name looks like a
 * slash), so it is matched against the workspaces the archive already knows,
 * and a match is named by `projectOf`, overrides included. With no match the
 * name is decoded from the directory as the session list decodes one, and
 * there is no path to show.
 */
export function projectForClaudeDir(projectDir: string, knownWorkspaces: Iterable<string>): { workspace: string | null; name: string } {
  for (const workspace of knownWorkspaces) {
    if (claudeProjectDirName(workspace) === projectDir) return { workspace, name: projectOf(workspace).name };
  }
  return { workspace: null, name: decodeClaudeDir(projectDir) };
}
