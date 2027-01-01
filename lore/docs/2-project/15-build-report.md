# Build report

A build report is what a verification measured: how long each step took, and
how big each app's build is. A nightly run that sends one shows when a page
starts to weigh more, or when the tests start to take longer.

## Measure a run

```bash
alepha verify --report
```

It runs the whole verification and writes its figures to
`node_modules/.alepha/verify-report.json`. A run that fails leaves no report to
send. What each figure counts is in
[the verify command](/docs/cli-commands-verify#measure-a-run).

## Send it

```bash
lore build push
```

Run it in the same folder. It sends the figures and no list of files. In CI, set
`LORE_API_KEY` to an account API key of a member whose rank may **Record
coverage and test totals** (`quality:push`), which a **Member** may by default.
A protected pipeline run has a key already: see
[In CI](/lore/docs/build-ci#in-ci-the-lore-command-line).

- **One report per branch and per day**, in UTC: the last push of the day replaces
  the ones before. `--branch` files it under another name than the checked-out
  branch. Two products of one repository that report into one project need two
  names, such as `main` and `mobile/main`.
- **The machine** is kept with the durations, since two machines do not compare.
  In a pipeline job it is the machine the job runs on. Elsewhere it is the
  processor and its number of cores, or what `--machine` says.
- **Nothing is sent** without a report, or with the report of a run that did not
  pass: the command says why and exits `1`.

A project keeps its last 500 reports.

## A nightly measure

A duration says something only when nothing else ran beside it. In a pipeline,
[a job that runs alone](/lore/docs/build-ci#a-job-that-runs-alone) waits for the
machine to be free, and holds the other jobs until it ends:

```json
{
  "triggers": { "schedule": { "cron": "0 3 * * *" } },
  "jobs": {
    "measure": {
      "machine": "builder",
      "exclusive": true,
      "timeoutMinutes": 120,
      "steps": [
        { "name": "Install", "run": "yarn" },
        { "name": "Verify", "run": "yarn alepha verify --report" },
        { "name": "Push", "run": "yarn lore build push" }
      ]
    }
  }
}
```

## From the command line

| Command                  | What it does                                         |
| ------------------------ | ---------------------------------------------------- |
| `alepha verify --report` | Run the verification and write its figures to a file |
| `lore build push`        | Send them to the project (`--branch`, `--machine`)   |
