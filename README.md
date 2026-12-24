<div align="center">
<h1>
<img
  src="framework/packages/alepha/assets/logo.svg"
  width="128"
  height="128"
  alt="Alepha logo"
  valign="middle"
/>
Alepha
</h1>

<p><b>Open-source tools to write, manage and host your apps.</b><br/>
Three products in one repository. Each works alone. Together they cover the path<br/>
from the first line of code to production, on machines you control.</p>

<a href="https://alepha.dev">alepha.dev</a> ·
<a href="https://alepha.dev/blog">Blog</a> ·
<a href="https://alepha.dev/changelog">Changelog</a>

</div>

|                             |        |                                                                   |
| --------------------------- | ------ | ----------------------------------------------------------------- |
| **[Framework](framework/)** | write  | One TypeScript framework, from database to UI                     |
| **[Lore](lore/)**           | manage | Issues, specs, releases, errors and AI agents in one app          |
| **[Bay](bay/)**             | host   | One npm package to host your apps and AI jobs on any Linux server |

## Framework

Server, ORM, auth, jobs and React with SSR, in one consistent style. An app starts as one route in one file, and the same build ships to Cloudflare Workers or to a container on any machine.

```bash
npm create alepha my-app
```

[Read more](framework/) · [Documentation](https://alepha.dev/framework) · [llms.txt](https://alepha.dev/llms.txt) · [npm](https://www.npmjs.com/package/alepha)

## Lore

Software projects for teams and agents: quests for the work, folios for the decisions, one inbox for what production reports. It works the same in the browser, in the `lore` CLI and over MCP. Use it at [lore.alepha.app](https://lore.alepha.app), or run your own:

```bash
docker run -p 3000:3000 -v lore:/data ghcr.io/alepha-dev/lore
```

[Read more](lore/) · [Documentation](https://alepha.dev/lore) · [Self-hosting](lore/docs/1-start/3-self-hosting.md)

## Bay

Your own VPS, without the yak shaving. An artifact goes in over SSH, an HTTPS URL comes out: reverse proxy, TLS, supervision, rollback and backups in one npm package run by Bun. No control port, no token.

```bash
curl -sSL https://alepha.dev/bay/install.sh | sudo sh
```

[Read more](bay/) · [Documentation](https://alepha.dev/bay) · [Install guide](bay/docs/1-guides/2-installation.md)

## Better together, never required

- `alepha build` writes an artifact. `alepha deploy` sends it to Cloudflare, or to a host running Bay.
- Lore keeps the artifacts, runs the deploys, and collects the errors and analytics the app reports.
- A Bay host enrolled in Lore shows its apps, backups and certificates in Lore's console, and runs agent jobs on your hardware.

An Alepha app needs neither Lore nor Bay. Lore tracks any codebase. Bay runs any Docker image.

## In this repository

| Path         | What                                                          |
| ------------ | ------------------------------------------------------------- |
| `framework/` | The `alepha` package, `create-alepha` and the `@alepha/*` kin |
| `lore/`      | The Lore app, and `@alepha/lore`: its CLI and client          |
| `bay/`       | `@alepha/bay`, the Bay server, run by Bun                     |
| `docs/`      | alepha.dev, the site documenting all three                    |

The three share one version and one release. See [Contributing](.github/CONTRIBUTING.md).

MIT licensed, see [LICENSE](LICENSE).
