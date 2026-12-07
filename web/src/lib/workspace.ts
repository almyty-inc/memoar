/**
 * The older names for the project helpers in `projects.ts`, kept so callers
 * written against them still read the same words.
 */
export {
  NO_PROJECT_LABEL as NO_WORKSPACE_LABEL,
  isNoProject as isNoWorkspace,
  projectName,
  projectPath as workspaceLabel,
} from './projects';
