import type { ProjectConfig } from './project-config.mjs';
export interface CheckApplicationOptions {
  readonly workspace?: ProjectConfig | null;
}
export function checkApplicationProject(
  configuration: ProjectConfig,
  options?: CheckApplicationOptions,
): Promise<readonly string[]>;
export function checkWorkspace(configuration: ProjectConfig): Promise<readonly string[]>;
export { loadProjectConfig, resolveWorkspaceRoot } from './project-config.mjs';
