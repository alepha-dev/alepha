# @lore/build

Lore's Build pillar: native git hosting on bare repositories (`$DATA_DIR/git/<backendRef>.git`), smart HTTP (`info/refs`, `git-upload-pack`, `git-receive-pack`), lease-renewing write locking (`GitRepoLock`), push recording (`#Q<n>` commits via `CommitReferenceRegistry`), and object-storage bundle backups with atomic auto-hydration.

## Boundaries

- Imports `@lore/core` only (`LorePackageGraph`). Never imports `@lore/plan`, `@lore/remember`, `@lore/ship`, `@lore/chat`, `@lore/prompts`, or `apps/lore`.
- Quality (`quality_runs`, coverage reports, `reports.quality`) lives permanently in `@lore/core`. The `build` capability gates git hosting directly with no sub-options.
- Hosted-repository API types are named `GitRepositoryController`, `GitRepositoryService`, and `gitRepositorySchema` to stay disjoint from `@lore/core`'s `CodeRepositoryController` / `CodeRepositoryService` / `codeRepositorySchema` (external forge connections).
