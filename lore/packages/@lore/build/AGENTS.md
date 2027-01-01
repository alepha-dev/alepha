# @lore/build

Lore's Build pillar: native git hosting on bare repositories (`$DATA_DIR/git/<backendRef>.git`), smart HTTP (`info/refs`, `git-upload-pack`, `git-receive-pack`), lease-renewing write locking (`GitRepoLock`), push recording (`#Q<n>` commits via `CommitReferenceRegistry`), and object-storage bundle backups with atomic auto-hydration.

## Boundaries

- Imports `@lore/core` only (`LorePackageGraph`). Never imports `@lore/plan`, `@lore/remember`, `@lore/ship`, `@lore/chat`, `@lore/prompts`, or `apps/lore`.
- Quality (`quality_runs`, coverage reports, `reports.quality`) lives permanently in `@lore/core`. The `build` capability gates git hosting directly with no sub-options.
- `$DATA_DIR/vendor` holds the commits-only clones of the public repositories that projects vendor (`VendorRemote`, #E277), shared by every project: a cache nothing backs up, safe to delete, and apart from `git/`, which holds the projects' own repositories.
- Hosted-repository API types are named `GitRepositoryService` and `gitRepositorySchema` to stay disjoint from `@lore/core`'s `CodeRepositoryController` / `CodeRepositoryService` / `codeRepositorySchema` (external forge connections). Each project with `build` enabled owns at most one `code_repositories` row (`projectId` unique index), auto-provisioned on `build` enable with `slug === project.slug`.
