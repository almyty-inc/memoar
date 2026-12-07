import { OAuthApi } from './client-oauth';
import type { ProjectPathStats } from '../project-index';
import type { ProjectOverride } from '../projects';

export interface ProjectList {
  paths: ProjectPathStats[];
  overrides: ProjectOverride[];
}

/** What a reader can change about a project. Null clears the name. */
export interface ProjectPatch {
  displayName?: string | null;
  addAliases?: string[];
  removeAliases?: string[];
  hidden?: boolean;
}

interface WireOverride {
  key: string;
  displayName?: string | null;
  aliases?: string[];
  hidden?: boolean;
}

function mapOverride(wire: WireOverride): ProjectOverride {
  return { key: wire.key, ...(wire.displayName ? { displayName: wire.displayName } : {}), aliases: wire.aliases ?? [], hidden: wire.hidden ?? false };
}

export class ProjectsApi extends OAuthApi {
  /**
   * Every folder the archive has sessions from, counted, and the reader's
   * project settings. An archive without the projects endpoint answers with
   * its session facets, which count folders but know nothing else.
   */
  async listProjects(): Promise<ProjectList> {
    this.requireArchive();
    try {
      const response = await this.request<{ paths: ProjectPathStats[]; overrides: WireOverride[] }>('/projects');
      return { paths: response.paths, overrides: response.overrides.map(mapOverride) };
    } catch {
      const facets = await this.request<{ workspaces: Array<{ path: string; sessions: number; lastUpdatedAt: string }> }>('/sessions/facets');
      return { paths: facets.workspaces.map((entry) => ({ path: entry.path, sessions: entry.sessions, lastActivityAt: entry.lastUpdatedAt })), overrides: [] };
    }
  }

  async updateProject(key: string, patch: ProjectPatch): Promise<ProjectOverride> {
    this.requireArchive();
    const wire = await this.request<WireOverride>(`/projects/${encodeURIComponent(key)}`, { method: 'PATCH', body: JSON.stringify(patch) });
    return mapOverride(wire);
  }
}
