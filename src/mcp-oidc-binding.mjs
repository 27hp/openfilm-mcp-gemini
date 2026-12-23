import { bindProject, bindSyntheticProject } from './mcp-project.mjs';

/** Select the binding for the fixture and explicit-project CLI modes. */
export function bindOidcProject({ fixture, project, paths }) {
  return fixture ? bindSyntheticProject(fixture.folder) : bindProject(project, paths);
}
