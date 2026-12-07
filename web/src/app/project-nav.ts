import { useEffect } from 'react';
import { projectSlug, type ProjectSummary } from '../lib/project-index';

/**
 * Opening a project's page from anywhere: a list row, a session header, the
 * command palette. The app listens for this and routes, so a chip deep in a
 * view does not need the router handed down to it.
 */
export const OPEN_PROJECT_EVENT = 'memoar:open-project';

export function openProject(key: string): void {
  window.dispatchEvent(new CustomEvent<{ key: string }>(OPEN_PROJECT_EVENT, { detail: { key } }));
}

/** Routes `openProject` to the project's address: its name, or its key. */
export function useOpenProject(projects: ProjectSummary[] | null, open: (slug: string) => void): void {
  useEffect(() => {
    const onOpenProject = (event: Event) => {
      const { key } = (event as CustomEvent<{ key: string }>).detail;
      const known = projects?.find((project) => project.key === key);
      open(known ? projectSlug(known, projects ?? []) : key);
    };
    window.addEventListener(OPEN_PROJECT_EVENT, onOpenProject);
    return () => window.removeEventListener(OPEN_PROJECT_EVENT, onOpenProject);
  }, [projects, open]);
}
