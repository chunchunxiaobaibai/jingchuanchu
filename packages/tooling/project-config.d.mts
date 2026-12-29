export type ApplicationPath = 'app' | 'pages' | 'game' | 'components' | 'themes' | 'account';
export type WorkspaceSharedLayer = 'contracts' | 'runtime' | 'ui' | 'assets';
export const defaultApplicationPaths: Readonly<Record<ApplicationPath, string>>;
export const workspaceSharedLayers: readonly WorkspaceSharedLayer[];
export class ProjectConfigError extends Error {
  readonly file: string;
  readonly field: string;
  constructor(file: string, field: string, message: string, cause?: unknown);
}
export interface WorkspaceMemberConfig {
  readonly member: true;
  readonly root?: string;
}
export interface WorkspaceRootConfig {
  readonly applications: readonly string[];
  readonly shared: Readonly<Partial<Record<WorkspaceSharedLayer, string>>>;
}
export interface ProjectConfig {
  readonly root: string;
  readonly file: string;
  readonly schemaVersion: 1 | 2 | 3;
  readonly profile: 'legacy-v0.4' | 'application' | 'workspace';
  readonly preset: 'core' | 'singleplayer';
  readonly style: 'css' | 'less';
  readonly paths: Readonly<Partial<Record<ApplicationPath, string>>>;
  readonly workspace?: WorkspaceRootConfig | WorkspaceMemberConfig;
}
export function loadProjectConfig(directory: string): Promise<ProjectConfig>;
export function resolveWorkspaceRoot(configuration: ProjectConfig): Promise<ProjectConfig | null>;
export function assertProjectPath(directory: string, target: string): Promise<void>;
