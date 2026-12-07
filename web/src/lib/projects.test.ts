import { afterEach, describe, expect, it } from 'vitest';
import { findProject, groupProjects, projectOptions, projectSlug } from './project-index';
import { claudeMemoryLocation, claudeProjectDirName, projectForClaudeDir, projectName, projectOf, projectPath, setProjectOverrides } from './projects';
import { projectName as legacyName, workspaceLabel } from './workspace';

afterEach(() => setProjectOverrides([]));

describe('a project name', () => {
  it('says "No project" for the placeholder paths', () => {
    for (const placeholder of ['/memoar/no-workspace', '/memoar/imports', '']) {
      expect(projectName(placeholder)).toBe('No project');
      expect(projectPath(placeholder)).toBe('No project');
      expect(legacyName(placeholder)).toBe('No project');
    }
  });

  it('is the repository folder, with the full path kept for a tooltip', () => {
    expect(projectName('/workspace/memoar/')).toBe('memoar');
    expect(workspaceLabel('/workspace/memoar')).toBe('/workspace/memoar');
    expect(projectName('C:\\Users\\ada\\code\\finokay')).toBe('finokay');
  });

  it('files a generic folder under the repository around it', () => {
    expect(projectOf('/Users/ada/memoar/web')).toMatchObject({ key: '/Users/ada/memoar', name: 'memoar', context: 'web' });
    expect(projectName('/Users/ada/memoar/web')).toBe('memoar / web');
  });

  it('files an agent worktree under its repository', () => {
    const project = projectOf('/Users/ada/workspace/memoar/.claude/worktrees/agent-a87d');
    expect(project).toMatchObject({ key: '/Users/ada/workspace/memoar', name: 'memoar', context: 'worktree agent-a87d' });
  });

  it('decodes a Claude Code project folder name', () => {
    expect(projectOf('/Users/ada/.claude/projects/-Users-ada-workspace-finokay').name).toBe('finokay');
  });

  it('groups agent task folders named after a request', () => {
    const one = projectOf('/Users/ada/tasks/referenced-chatgpt-conversation-this-is-an');
    const two = projectOf('/Users/ada/tasks/fix-the-login-page-redirect');
    expect(one.key).toBe(two.key);
    expect(one.name).toBe('Agent tasks');
  });

  it('calls temporary and home folders what they are', () => {
    expect(projectName('/Users/ada')).toBe('Home folder');
    expect(projectOf('/private/var/folders/x/T/abc').name).toBe('Temporary folders');
  });
});

describe('project overrides', () => {
  it('rename a project and fold other folders into it, keeping the detected name', () => {
    setProjectOverrides([{ key: '/w/memoar', displayName: 'Memoar app', aliases: ['/old/memoar-v1'], hidden: false }]);
    expect(projectOf('/w/memoar')).toMatchObject({ name: 'Memoar app', detectedName: 'memoar' });
    expect(projectOf('/old/memoar-v1')).toMatchObject({ key: '/w/memoar', name: 'Memoar app' });
    const grouped = groupProjects([
      { path: '/w/memoar', sessions: 2, lastActivityAt: '2026-01-02' },
      { path: '/old/memoar-v1', sessions: 3, lastActivityAt: '2026-01-05' },
    ]);
    expect(grouped).toHaveLength(1);
    expect(grouped[0]).toMatchObject({ sessions: 5, lastActivityAt: '2026-01-05', paths: ['/w/memoar', '/old/memoar-v1'] });
  });

  it('leave a hidden project out of the picker', () => {
    setProjectOverrides([{ key: '/w/secret', aliases: [], hidden: true }]);
    const options = projectOptions(groupProjects([
      { path: '/w/secret', sessions: 1, lastActivityAt: '2026-01-01' },
      { path: '/w/open', sessions: 1, lastActivityAt: '2026-01-01' },
    ]), true);
    expect(options.map((option) => option.label)).toEqual(['open']);
  });
});

describe('project options and addresses', () => {
  it('are sorted by name, carry counts, and tell same-named projects apart', () => {
    const projects = groupProjects([
      { path: '/b/finokay', sessions: 3, lastActivityAt: '2026-01-03' },
      { path: '/one/api', sessions: 1, lastActivityAt: '2026-01-02' },
      { path: '/two/api', sessions: 2, lastActivityAt: '2026-01-01' },
    ]);
    expect(projectOptions(projects, true).map((option) => option.label)).toEqual(['api (one)', 'api (two)', 'finokay']);
    expect(projectSlug(projects[0]!, projects)).toBe('finokay');
    expect(projectSlug(projects[1]!, projects)).toBe('/one/api');
    expect(findProject('FINOKAY', projects)?.key).toBe('/b/finokay');
    expect(findProject('/two/api', projects)?.sessions).toBe(2);
  });
});

describe('a Claude Code project folder', () => {
  it('names a project by its folder', () => {
    expect(projectName('/Users/someone/workspace/memoar')).toBe('memoar');
  });

  it('encodes a path the way Claude Code names its project folders', () => {
    expect(claudeProjectDirName('/Users/someone/work/my.app')).toBe('-Users-someone-work-my-app');
  });

  it('finds the project a Claude Code memory folder belongs to', () => {
    const location = claudeMemoryLocation('/home/someone/.claude/projects/-work-almyty-infra/memory/MEMORY.md');
    expect(location).toEqual({ folder: '/home/someone/.claude/projects/-work-almyty-infra/memory', projectDir: '-work-almyty-infra', file: 'MEMORY.md' });
    // A dash in a folder name is why known workspaces are matched first.
    expect(projectForClaudeDir('-work-almyty-infra', ['/work/almyty-infra'])).toEqual({ workspace: '/work/almyty-infra', name: 'almyty-infra' });
    expect(projectForClaudeDir('-work-almyty', [])).toEqual({ workspace: null, name: 'almyty' });
    expect(projectForClaudeDir('-Users-someone-workspace-my-app', [])).toEqual({ workspace: null, name: 'my-app' });
    expect(claudeMemoryLocation('/work/demo/AGENTS.md')).toBeNull();
  });

  it('names a matched folder the way the reader renamed its project', () => {
    setProjectOverrides([{ key: '/work/almyty-infra', displayName: 'Infra', aliases: [], hidden: false }]);
    expect(projectForClaudeDir('-work-almyty-infra', ['/work/almyty-infra']).name).toBe('Infra');
  });
});
