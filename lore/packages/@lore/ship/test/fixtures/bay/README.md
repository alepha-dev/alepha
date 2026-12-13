# Bay wire fixtures

Frames, uploads and compose files Lore's specs replay. They pin the shapes Lore
reads and sends; a change to the wire format changes them in the same commit.

- `wire-v1/`, `wire-v2/`: command and result frames, read by `bay-app-deploy`,
  `bay-removal`, `stack-deploy` and `stack-member-deploy` specs.
- `compose/`: compose files accepted and refused, with the refusal words, read
  by `stack-model.spec.ts`.
- `backup-results/`: what the backup commands upload, read by
  `apps/lore/test/host-backup-results.spec.ts`.

`apps/e2e/cli/machine.e2e.spec.ts` runs the real Bay against a real Lore, and
is what catches a fixture that fell behind.
