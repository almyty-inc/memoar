import { useCallback, useEffect, useMemo, useState } from 'react';
import { memoarApi } from '../lib/api';
import type { ProjectList, ProjectPatch } from '../lib/api/client-projects';
import { groupProjects, type ProjectSummary } from '../lib/project-index';
import { setKnownWorkspaces, setProjectOverrides } from '../lib/projects';

export interface ProjectsState {
  /** Null until the archive has answered. */
  projects: ProjectSummary[] | null;
  update: (key: string, patch: ProjectPatch) => Promise<void>;
}

export type LoadProjects = () => Promise<ProjectList>;

const defaultLoad: LoadProjects = () => memoarApi.listProjects();

/**
 * The archive's projects, with the reader's settings applied everywhere.
 *
 * The overrides are handed to `projects.ts` before the state changes, so the
 * render that follows names every project the new way, on every screen.
 * `refresh` is any value that changes when the archive may have new sessions.
 */
export function useProjects(enabled: boolean, refresh: unknown, load: LoadProjects = defaultLoad): ProjectsState {
  const [list, setList] = useState<ProjectList | null>(null);

  useEffect(() => {
    if (!enabled) return undefined;
    let active = true;
    load().then((loaded) => {
      if (!active) return;
      setProjectOverrides(loaded.overrides);
      setKnownWorkspaces(loaded.paths.map((entry) => entry.path));
      setList(loaded);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [enabled, refresh, load]);

  const update = useCallback(async (key: string, patch: ProjectPatch) => {
    const saved = await memoarApi.updateProject(key, patch);
    setList((current) => {
      if (!current) return current;
      const overrides = [...current.overrides.filter((item) => item.key !== saved.key), saved];
      setProjectOverrides(overrides);
      return { ...current, overrides };
    });
  }, []);

  const projects = useMemo(() => (list ? groupProjects(list.paths) : null), [list]);
  return { projects, update };
}
