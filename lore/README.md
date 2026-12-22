# Alepha Lore

**Software projects for teams and agents.** Track issues and specs, publish
releases, watch production errors and talk in project chat rooms. Everything
works the same in the browser, in the `lore` CLI and over MCP.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../docs/public/screenshots/lore/board-dark.png" />
  <img src="../docs/public/screenshots/lore/board-light.png" alt="The board: quests by status, moved from column to column" />
</picture>

## Run it

```bash
docker run -p 3000:3000 -v lore:/data ghcr.io/alepha-dev/lore
```

Use it at [lore.alepha.app](https://lore.alepha.app), or run your own: one
Docker image, with no database to install and no environment variable to
set, for amd64 and arm64. Open `http://localhost:3000` and register: the first
account is the administrator. The [quickstart](docs/1-start/2-quickstart.md)
goes from there to a first project, and
[self-hosting](docs/1-start/3-self-hosting.md) says what to set before real
work goes in.

## Connect your agent

Lore is an MCP server. A coding agent reads the project's folios before it
starts, picks up a quest, ticks its objectives and writes down what it learned,
in the same place your team works.

```bash
claude mcp add --transport http lore https://lore.example.com/mcp
```

Your browser asks you to approve the connection once. From then on the agent is
you, with your rank in each project, and never more: no instance
administration, no API keys, no account settings.

Every MCP tool has its `lore` command, for a shell or a CI job:

```bash
npm i -g @alepha/lore
lore login
lore project context
lore quest list --status in_progress
```

## What is inside

| Area         | What it holds                                                                                                                    | Docs                                |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| **Plan**     | Quests, epics and releases, on a list or a board. Requirements, use cases and personas, with a traceability matrix               | [docs/3-plan](docs/3-plan/)         |
| **Remember** | Folios: Markdown notes and tables of typed rows, in a tree, linked to the work, every version kept                               | [docs/4-remember](docs/4-remember/) |
| **Ship**     | Apps, deploys and hosts. Healthchecks, analytics, and one inbox where each distinct error counts once                            | [docs/6-ship](docs/6-ship/)         |
| **Agents**   | The MCP server, prompts, an assistant, and jobs that run Claude Code, GitHub Copilot CLI, Antigravity or Codex on your own hosts | [docs/7-agents](docs/7-agents/)     |

A project turns on only the capabilities it uses, and its
[members, chat, dashboard and reports](docs/2-project/) sit around them. Your
code stays on GitHub: name the repository and Lore links every quest to its
commits and pull requests.

## With Alepha, and without

Lore tracks any codebase, in any language. For an [Alepha](../framework/) app it
does more: it keeps the build artifacts, runs the deploys, and receives the
errors and analytics the app reports. It can also drive a [Bay](../bay/) host,
within a fixed list of verbs.

## In this folder

| Path                    | What                                                                            |
| ----------------------- | ------------------------------------------------------------------------------- |
| `apps/lore`             | The Lore app, on Bun or Node, with SQLite or Postgres                           |
| `packages/@alepha/lore` | `@alepha/lore` on npm: the `lore` CLI, the client and the sigil                 |
| `apps/e2e`              | End-to-end suites over built artefacts: the browser and the CLI, Bay's included |
| `docs/`                 | The documentation, published at [alepha.dev/lore](https://alepha.dev/lore)      |

Reference: [CLI](docs/8-reference/1-cli.md) · [MCP tools](docs/8-reference/2-mcp-tools.md).

MIT licensed.
