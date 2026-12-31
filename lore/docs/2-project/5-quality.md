# Quality

Quality is what your tests say about the code: coverage and test counts,
pushed by CI after each run, kept per branch, and drawn over time. It is a
tab of Reports: turn on Reports' **Quality** option in
**Settings ▸ General ▸ Capabilities**.
See [Capabilities](/lore/docs/project-capabilities).

## Pushing a run

Quality shows only what a pipeline sends. After the tests, one command sends
the run of the current checkout:

```bash
lore quality push
```

It reads `coverage/coverage-summary.json` and `coverage/test-results.json`,
the two files `alepha test --coverage` writes, and files the run under the
checked-out branch; `--branch` names another. In CI, set `LORE_API_KEY` to an
account API key of a member whose rank may **Record coverage and test totals**
(`quality:push`), which a **Member** may by default. Lore keeps one run per
branch and per day.

A test runner may measure less than another: `bun test` counts lines and
functions, and no branches or statements. Such a run is accepted, and Quality
shows the missing measures as `-`, never as 0%.

## The Quality report

Open **Reports ▸ Quality**, and pick the branch whose runs it shows.

- **Line coverage**, **Branch coverage**, **Tests** and **Run time** of the
  latest run, against the period before and the coverage target when one is set.
- **Coverage** and **Tests**: one point per run.
- **Coverage at each release**: the coverage of the run whose commit each
  release artifact was built from.
- **Runs**: every run of the period.

Until a run arrives, the report says how to push one.

## A coverage target

**Settings ▸ General ▸ Reports** holds two separate fields under **Quality**:

- **Coverage target (%)** is drawn as a line on the coverage chart of the
  report. It alerts no one.
- **Coverage alert threshold (%)** is the alert: Lore tells you once when a
  push on `main` reports line coverage under it, then again only after
  coverage has come back above it. `lore threshold set --coverage-min` sets it
  from the command line.

Who is told is set on **Settings ▸ Notifications**. See
[Notifications](/lore/docs/project-notifications).

## On the dashboard

The **Coverage** card shows line coverage over the recorded runs, and the
**Code quality** preset puts coverage over time, the latest coverage and the
failing tests on one dashboard. See [Dashboard](/lore/docs/project-dashboard).

## From the command line

| Command                       | What it does                                      |
| ----------------------------- | ------------------------------------------------- |
| `lore quality push`           | Send the coverage and test totals of the last run |
| `lore threshold get`          | The coverage and open-errors alert thresholds     |
| `lore threshold set`          | Set or clear a threshold (`--coverage-min`)       |
| `lore project report quality` | The Quality report's figures, for a period        |

The full list is in [The lore CLI](/lore/docs/reference-cli#quality).
