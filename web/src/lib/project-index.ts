import { displayFolder, NO_PROJECT_KEY, projectOf, readableFolder } from './projects';

/** One folder's sessions, as the archive counts them. */
export interface ProjectPathStats {
  path: string;
  sessions: number;
  lastActivityAt: string;
  agents?: string[];
  tokenCount?: number;
  branches?: string[];
}

/** A project: every folder that belongs to it, added up. */
export interface ProjectSummary {
  key: string;
  name: string;
  /** Original label before adding a folder to distinguish duplicate names. */
  shortName?: string;
  detectedName: string;
  paths: string[];
  sessions: number;
  lastActivityAt: string;
  agents: string[];
  tokenCount: number;
  branches: string[];
  hidden: boolean;
}

/** The folder that tells a project apart from another with its name. */
function placeOf(key: string): string | undefined {
  // The folder above the project's own, or for agent tasks, keyed
  // `/holder/*`, the folder that holds the tasks.
  const folder = key.split('/').filter(Boolean).at(-2);
  return folder ? readableFolder(folder) : undefined;
}

/**
 * Two projects with one name are told apart by the folder they sit in, and
 * by their whole folder when that is not enough.
 */
function disambiguate(projects: ProjectSummary[]): void {
  const count = (label: (project: ProjectSummary) => string) => {
    const seen = new Map<string, number>();
    for (const project of projects) seen.set(label(project).toLocaleLowerCase(), (seen.get(label(project).toLocaleLowerCase()) ?? 0) + 1);
    return (project: ProjectSummary) => seen.get(label(project).toLocaleLowerCase()) ?? 0;
  };
  const byName = count((project) => project.name);
  const withPlace = (project: ProjectSummary) => {
    const place = placeOf(project.key);
    return place ? `${project.name} (${place})` : project.name;
  };
  const byPlace = count(withPlace);
  const labels = projects.map((project) => {
    if (byName(project) < 2) return project.name;
    return byPlace(project) < 2 ? withPlace(project) : `${project.name} (${project.key.replace(/\/\*$/u, '')})`;
  });
  projects.forEach((project, index) => {
    if (project.name !== labels[index]) project.shortName = project.name;
    project.name = labels[index]!;
  });
}

/** Folders grouped into projects, most recently active first. */
export function groupProjects(paths: readonly ProjectPathStats[]): ProjectSummary[] {
  const byKey = new Map<string, ProjectSummary>();
  for (const entry of paths) {
    const project = projectOf(entry.path);
    const current = byKey.get(project.key) ?? {
      key: project.key, name: project.name, detectedName: project.detectedName, paths: [], sessions: 0,
      lastActivityAt: entry.lastActivityAt, agents: [], tokenCount: 0, branches: [], hidden: project.hidden,
    };
    current.paths.push(entry.path);
    current.sessions += entry.sessions;
    if (entry.lastActivityAt > current.lastActivityAt) current.lastActivityAt = entry.lastActivityAt;
    current.agents = [...new Set([...current.agents, ...(entry.agents ?? [])])];
    current.branches = [...new Set([...current.branches, ...(entry.branches ?? [])])];
    current.tokenCount += entry.tokenCount ?? 0;
    byKey.set(project.key, current);
  }
  const grouped = [...byKey.values()];
  disambiguate(grouped);
  return grouped.sort((left, right) => right.lastActivityAt.localeCompare(left.lastActivityAt));
}

/**
 * The address part for a project: its name when no other project shares it,
 * its key otherwise. Both resolve back with `findProject`.
 */
export function projectSlug(project: Pick<ProjectSummary, 'key' | 'name'>, all: readonly ProjectSummary[]): string {
  const shared = all.filter((other) => other.name.toLocaleLowerCase() === project.name.toLocaleLowerCase()).length > 1;
  return shared || project.key === NO_PROJECT_KEY ? project.key : project.name;
}

export function findProject(slug: string, all: readonly ProjectSummary[]): ProjectSummary | undefined {
  return all.find((project) => project.key === slug)
    ?? all.find((project) => project.name.toLocaleLowerCase() === slug.toLocaleLowerCase());
}

export interface ProjectOption {
  value: string;
  label: string;
  count?: number;
}

/**
 * Projects for a picker: by name, each with its session count when known.
 * Two projects with one name are told apart by the folder above.
 */
export function projectOptions(projects: readonly Pick<ProjectSummary, 'key' | 'name' | 'sessions' | 'hidden'>[], counted: boolean): ProjectOption[] {
  const seen = new Map<string, number>();
  for (const project of projects) seen.set(project.name, (seen.get(project.name) ?? 0) + 1);
  return projects
    .filter((project) => !project.hidden)
    .map((project) => {
      const parent = project.key.split('/').filter(Boolean).at(-2);
      const label = (seen.get(project.name) ?? 0) > 1 && parent ? `${project.name} (${parent})` : project.name;
      return { value: project.key, label: displayFolder(label), ...(counted ? { count: project.sessions } : {}) };
    })
    .sort((left, right) => left.label.localeCompare(right.label, undefined, { sensitivity: 'base' }));
}
