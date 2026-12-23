# A project on Lore, end to end

A project hosted on Lore runs its whole flow on Lore: its code, its checks,
its builds, its deploys and its releases. There is nothing to wire by hand:
no repository to connect, no API key to store as a CI secret, no deploy
script. This page is the starter a project copies.

```mermaid
flowchart LR
  land["push to lore/land"] --> verify["Verify"]
  verify -->|green| ff["fast-forward main"]
  ff --> assemble["Assemble pipeline"]
  assemble -->|"artifact app@latest"| deploy["Deploy (copy follows latest)"]
  dispatch["Release pipeline, dispatched"] --> publish["lore releases publish"]
```

| Step         | What runs it                                           | Where it is defined                   |
| ------------ | ------------------------------------------------------ | ------------------------------------- |
| **Verify**   | Lore, on every push to `lore/land`                     | the `verify` script of `package.json` |
| **Assemble** | a CI pipeline on each push to `main`                   | **Settings ▸ Pipelines**              |
| **Deploy**   | Lore, when a build of the tag a copy follows is pushed | the copy's **Follows tag**            |
| **Release**  | a CI pipeline you dispatch, with inputs                | **Settings ▸ Pipelines**              |

## 1. The project and its repository

Create the project with **Build** on. Its repository is on Lore at once,
connected with no step of its own (see
[Repository](/lore/docs/build-repositories)); clone it with
`lore clone <project>`. Lend the project a machine with runners on (see
[Machines](/lore/docs/project-hosts)): it runs the checks, the pipelines and
the agent jobs.

## 2. `package.json`

At the root of the repository, beside its lockfile:

```json
{
  "name": "acme",
  "scripts": { "verify": "alepha verify" }
}
```

`name` is the project, for `alepha deploy` and every `lore` command. The
lockfile says how to install, before every agent job with a checkout and
before Verify. `verify` is the check Lore runs on `lore/land` before it moves
`main`, and the command agent jobs are told to run. `main` takes no commit
whose `verify` status is not green: the landing job's fast-forward is the way
in.

A `lore.json` is for the exceptions only: a project with another name or on
another instance, another install or check, or folders to keep between Verify
runs (`cache`). See [CI pipelines](/lore/docs/build-ci).

## 3. Assemble: build and push on every push to `main`

A pipeline whose push trigger is `main` builds the app and pushes the build.
Save it as `assemble.json` and create it with
`lore ci pipeline create assemble -f assemble.json` (or in **Settings ▸
Pipelines**):

```json
{
  "name": "Assemble",
  "triggers": { "push": { "branches": ["main"] } },
  "jobs": {
    "build": {
      "cache": ["node_modules", ".yarn/cache"],
      "steps": [
        { "name": "Install", "run": "yarn install --immutable" },
        { "name": "Build", "run": "yarn alepha build" },
        { "name": "Push", "run": "yarn lore artifacts push --tag latest" }
      ]
    }
  }
}
```

A run on `main` or a tag, or dispatched on either, gets `LORE_URL` and `LORE_API_KEY`
from Lore: a key made for that one job, which reaches this project only and
stops working when the job ends. `lore artifacts push` needs nothing else, and
no secret holds a key. Runs on other branches, and on `lore/land`, get no key.

## 4. Deploy: a copy follows `latest`

On the copy's **Settings**, under **Follows tag**, type `latest` and
**Save**, or:

```bash
lore apps instance update --app acme --env production --follow-tag latest
```

Every new build of `latest` is then deployed to the copy, as the member whose
run pushed it, one deploy at a time and never halfway through another. There
is no `lore deploy` anywhere in the flow. Clearing the tag stops it. See
[Deploying](/lore/docs/ship-deploying).

## 5. Release: a pipeline you dispatch

A pipeline with a dispatch trigger and typed inputs cuts the release from
`main`, pushes its tag and publishes the release notes Lore already holds:

```json
{
  "name": "Release",
  "triggers": {
    "dispatch": {
      "inputs": {
        "bump": {
          "type": "choice",
          "options": ["patch", "minor", "major"],
          "default": "patch",
          "required": true
        },
        "dry_run": { "type": "boolean", "default": false }
      }
    }
  },
  "jobs": {
    "release": {
      "steps": [
        { "name": "Install", "run": "yarn install --immutable" },
        {
          "name": "Cut",
          "run": "yarn lore releases cut --bump \"$LORE_INPUT_BUMP\" --env-file release.env"
        },
        {
          "name": "Push the tag",
          "run": ". ./release.env && [ \"$LORE_INPUT_DRY_RUN\" = true ] || git push \"$(printf %s \"$LORE_URL\" | sed \"s#://#://x-lore-token:$LORE_GIT_TOKEN@#\")/$LORE_PROJECT.git\" \"$VERSION\""
        },
        {
          "name": "Publish",
          "run": ". ./release.env && [ \"$LORE_INPUT_DRY_RUN\" = true ] || yarn lore releases publish --tag \"$VERSION\""
        }
      ]
    }
  }
}
```

Start it from **Settings ▸ Pipelines** or with
`lore ci dispatch release --inputs bump=minor`. Each input reaches the steps
as `LORE_INPUT_<NAME>`. The run's git token, `LORE_GIT_TOKEN`, may create
tags and nothing else: it pushes the new tag, and a push of `main` with it is
refused. `lore releases cut` makes its release commit locally, so the tag is
what reaches the repository. The
Lore release is the release notes: there is no other changelog to publish.

## What is left to you

- The checks themselves: what `verify` runs is the project's.
- Which copies follow which tag: a staging copy following `latest` and a
  production copy deployed by hand is a common split.
