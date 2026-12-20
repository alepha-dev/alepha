/**
 * How code reaches the default branch for a project (#E244, #Q5749):
 *
 * - `quest`: Quest Flow (branch-native landing — `q/<id>` / `e/<n>` ->
 *   `lore/land` -> fast-forward `main`, zero PRs). Default on Lore Git.
 * - `pr`: Pull Request flow (branches open PRs on the forge). Default on
 *   external forges (GitHub, GitLab) unless the project opts into `quest`.
 */
export const LANDING_MODES = ["quest", "pr"] as const;

export type LandingMode = (typeof LANDING_MODES)[number];

/**
 * Resolves the effective landing mode for a project: explicit `landingMode`
 * wins, otherwise Lore Git defaults to `"quest"` and external forges to `"pr"`.
 */
export const effectiveLandingMode = (
  project?: {
    landingMode?: LandingMode | null;
    repositoryProvider?: string | null;
  } | null,
): LandingMode => {
  if (project?.landingMode === "quest" || project?.landingMode === "pr") {
    return project.landingMode;
  }
  return project?.repositoryProvider === "lore" ? "quest" : "pr";
};

/**
 * Whether the project uses pure Quest Flow (zero-PR branch-native landing).
 */
export const isQuestFlowProject = (
  project?: {
    landingMode?: LandingMode | null;
    repositoryProvider?: string | null;
  } | null,
): boolean => effectiveLandingMode(project) === "quest";
