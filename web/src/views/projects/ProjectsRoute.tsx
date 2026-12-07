import { useEffect, useMemo, useState } from 'react';
import { memoarApi } from '../../lib/api';
import type { ProjectPatch } from '../../lib/api/client-projects';
import { findProject, projectSlug, type ProjectSummary } from '../../lib/project-index';
import { projectOf } from '../../lib/projects';
import type { Machine, MemoryDocument, SessionSummary } from '../../lib/types';
import { ProjectPage } from './ProjectPage';
import { ProjectsView } from './ProjectsView';

/**
 * /projects and /projects/:name. The instruction files are read once here, so
 * the list can count them per project and a project's page can list its own.
 */
export function ProjectsRoute({ slug, projects, machines, onOpenProject, onAllProjects, onOpenSession, onOpenMemory, onUpdate }: {
  /** The project the address names, or undefined for the list. */
  slug: string | undefined;
  projects: ProjectSummary[] | null;
  machines: Machine[];
  onOpenProject: (slug: string) => void;
  onAllProjects: () => void;
  onOpenSession: (session: SessionSummary) => void;
  onOpenMemory: () => void;
  onUpdate: (key: string, patch: ProjectPatch) => Promise<void>;
}) {
  const [memory, setMemory] = useState<MemoryDocument[] | null>(() => (memoarApi.authenticated ? null : []));
  useEffect(() => {
    if (!memoarApi.authenticated) return undefined;
    let live = true;
    memoarApi.listMemory().then((response) => { if (live) setMemory(response.items); }).catch(() => { if (live) setMemory([]); });
    return () => { live = false; };
  }, []);

  // Recomputed with the projects, which change when an override does.
  const memoryByProject = useMemo(() => {
    const byKey = new Map<string, MemoryDocument[]>();
    for (const document of memory ?? []) {
      if (!document.workspacePath) continue;
      const key = projectOf(document.workspacePath).key;
      byKey.set(key, [...(byKey.get(key) ?? []), document]);
    }
    return byKey;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- projects carry the overrides projectOf reads.
  }, [memory, projects]);
  const counts = useMemo(() => new Map([...memoryByProject].map(([key, documents]) => [key, documents.length])), [memoryByProject]);

  if (slug === undefined) {
    return <ProjectsView projects={projects} memoryCounts={counts} onOpen={(project) => onOpenProject(projectSlug(project, projects ?? []))} />;
  }
  if (projects === null) return <div className="page project-page"><p className="loading-line" role="status">Loading project</p></div>;
  const project = findProject(slug, projects);
  return (
    <ProjectPage
      project={project}
      projects={projects}
      memory={memory === null ? null : project ? memoryByProject.get(project.key) ?? [] : []}
      machines={machines}
      onBack={onAllProjects}
      onOpenSession={onOpenSession}
      onOpenMemory={onOpenMemory}
      onUpdate={async (key, patch) => {
        await onUpdate(key, patch);
        // A rename moves the address with it.
        if (patch.displayName !== undefined && project) onOpenProject(patch.displayName ?? project.detectedName);
      }}
    />
  );
}
