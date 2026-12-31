# Contributing to Bay

Bay is one TypeScript workspace, run by Bun. [AGENTS.md](./AGENTS.md) holds the
rules of the code and its contracts with the framework and Lore, and
[DESIGN.md](./DESIGN.md) the reasons behind its shape. The repository's
[contributing guide](../.github/CONTRIBUTING.md) applies here too.

## Working on Bay

```bash
yarn v        # lint, typecheck, bun test, the bundle, the packed tarball smoke
yarn test     # the suite alone
```

The tests that drive a real Docker daemon skip without one. Some of the
runner tests need root and skip otherwise.

## Structure

```
src/
  bin/          the `bay` entry point
  commands/     the CLI: start, stop, get/set/del, apps, stacks, runners, doctor
  config/       config.json and state.json, written atomically at 0600
  control/      the unix socket the CLI and BayAdapter reach the daemon through
  daemon/       the modules' lifecycle
  link/         the WebSocket to Lore: commands, acks, inventory
  metrics/      host gauges and watched units
  apps/         deploys, the reverse proxy, Docker supervision
  backups/      snapshot, verify, upload, prune, restore
  stacks/       Compose stacks, raw TCP and TLS forwarding
  ingress/      cloudflare, caddy or none
  runners/      agent jobs: lanes, workspaces, logs, outcomes
  upgrade/      npm install with provenance, handoff, rollback
scripts/        build (bundle + metafile check), smoke, compile and
                smoke-binary (the AOT binary, nightly), and install.sh's tests
```
