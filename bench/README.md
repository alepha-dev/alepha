# Vite against Bun

This branch is a prototype of Alepha with no Vite, Vitest or Oxc. It is never meant to land.

```bash
bun install
bun bench/run.ts
```

The script checks out the commit this branch starts from in `.claude/worktrees/bench-vite` (Vite, Vitest, Oxc), installs it with Yarn, and runs the same work on both sides, alternating them. Before each measure it waits until the machine is idle: under 10% of CPU for 20 seconds, on AC power. It can be started on a busy machine and left alone. Results go to `bench/results/`, and are written after each measure, so an interrupted run keeps what it has.

| Option            | Meaning                                                                    |
| ----------------- | -------------------------------------------------------------------------- |
| `--only lint,dev` | Among `lint`, `typecheck`, `test`, `build`, `dev`                          |
| `--match shop`    | Only the measures whose name matches this pattern                          |
| `--runs 3`        | Runs of each measure, 3 by default; the median is reported. Tests run once |
| `--now`           | Do not wait for an idle machine. The numbers are then not worth quoting    |
| `--dry`           | List what would run                                                        |

The server suites of `alepha` and `@alepha/commerce` need Postgres, Redis and S3, and run only when `POSTGRES_TEST_URL` is set.

`dev` measures the server without hot reload on the Bun side: an edit marks the app stale, and the next request rebuilds it.
