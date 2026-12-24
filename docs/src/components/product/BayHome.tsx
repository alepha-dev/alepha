import { cn, Segmented } from "@alepha/ui";
import {
  IconArrowRight,
  IconBook,
  IconBrandGithub,
  IconShieldLock,
} from "@tabler/icons-react";
import { Fragment, useState } from "react";

import { useSiteCopy } from "../../i18n/useSiteCopy.ts";
import { BlogBlockView } from "../blog/BlogBlocks.tsx";
import AgentStation from "../home/AgentStation.tsx";
import CopyCommand from "../home/CopyCommand.tsx";
import ScrollButton from "../home/ScrollButton.tsx";
import EcosystemFooter from "../layout/EcosystemFooter.tsx";
import ProductShader from "../shaders/ProductShader.tsx";
import BayEmblem from "../shared/BayEmblem.tsx";
import CtaButton from "../shared/CtaButton.tsx";

type BayViewKey = "status" | "backups" | "jobs";

const VIEWS: BayViewKey[] = ["status", "backups", "jobs"];

interface ConsoleCommand {
  cmd: string;
  /** The class that sizes the row's columns. */
  columns: string;
  rows: string[][];
}

/**
 * What each command prints, as `bay/src/commands` writes it, with fewer lines:
 * `AppsCommand`, `AppsBackupCommand` and `RunnersCommand`.
 */
const CONSOLE: Record<BayViewKey, ConsoleCommand[]> = {
  status: [
    {
      cmd: "bay apps list",
      columns: "is-apps",
      rows: [
        [
          "acme/production",
          "running",
          "2026-12-20-091204.318",
          "acme.example.com",
        ],
        [
          "acme/staging",
          "running",
          "2026-12-23-164051.902",
          "staging.example.com",
        ],
        [
          "site/production",
          "serving",
          "2026-12-18-080733.145",
          "www.example.com",
        ],
      ],
    },
  ],
  backups: [
    {
      cmd: "bay apps backup acme/production",
      columns: "is-fields",
      rows: [
        ["app", "acme/production"],
        ["target", "s3://bay-backups/apps (ok)"],
        [
          "last",
          "2026-12-24T03:00:02.417Z acme-production/db/20261224T030002Z/manifest.json",
        ],
        ["stored", "14 backup(s), 61236224 bytes"],
      ],
    },
    {
      cmd: "bay apps backup acme/production --verify",
      columns: "is-line",
      rows: [
        [
          "restore test passed on acme-production/db/20261224T030002Z/manifest.json",
        ],
      ],
    },
  ],
  jobs: [
    {
      cmd: "bay runners workspaces",
      columns: "is-workspaces",
      rows: [
        ["acme/.mirror", "mirror", "2026-12-24T09:41:17.206Z"],
        ["acme/chat-5d2e81c4", "workspace", "2026-12-24T08:15:49.630Z"],
        ["acme/job-91b7f03a", "worktree", "2026-12-24T09:41:22.874Z"],
      ],
    },
  ],
};

/** The states drawn in green. */
const LIVE = new Set(["running", "serving", "worktree"]);

/** The stack the stacks section shows, from the Bay stacks guide. */
const STACK_FILE = `services:
  db:
    image: postgres:17-alpine
    volumes: [pgdata:/var/lib/postgresql/data]
    x-lore:
      backup:
        postgres: { user: app, db: app }
  redis:
    image: redis:7-alpine
  web:
    depends_on: [db, redis]
    x-lore:
      app: myapp
      routes: ["@"]
volumes:
  pgdata:`;

const BayHome = () => {
  const { copy } = useSiteCopy();
  const page = copy.bayPage;
  const [view, setView] = useState<BayViewKey>("status");

  const currentView = copy.bayPage.views[view];

  return (
    <div className="terminal-page grid-bg home-snap eco-page docs-accent-bay">
      {/* Screen 1: Bay Hero with Harbor Cyan WebGL shader */}
      <section id="bay-hero" className="home-block eco-hero">
        <ProductShader variant="bay" className="eco-hero-shader" />

        <div className="eco-hero-center container">
          <div className="eco-lore-emblem eco-product-emblem">
            <BayEmblem size={220} />
          </div>

          {/* As on the framework page, the emblem is the headline: the name
              and the tagline stay in the `h1` for search and screen readers. */}
          <h1 className="sr-only">
            {copy.bayPage.heroTitle}. {copy.bayPage.heroSub}
          </h1>

          <p className="hero-lead hero-lead-wide">{copy.bayPage.heroLead}</p>

          <div className="eco-hero-cmd">
            <CopyCommand command={copy.bayPage.installCmd} />
          </div>

          <div className="eco-hero-actions">
            <CtaButton href="/bay/docs/guides-introduction" tone="bay">
              {copy.bayPage.docsCta}
              <IconBook data-icon="inline-end" />
            </CtaButton>

            <CtaButton href="/bay/docs/guides-security" tone="ghost">
              {copy.bayPage.securityCta}
              <IconShieldLock data-icon="inline-end" />
            </CtaButton>
          </div>
        </div>

        <ScrollButton targetId="bay-deploy" />
      </section>

      {/* 2 - one deploy (alt) */}
      <section
        id="bay-deploy"
        className="home-block home-section home-section-alt"
      >
        <div className="container-wide container">
          <div className="admin-layout">
            <div className="admin-left">
              <h2 className="section-title">{page.deploy.title}</h2>
              <p className="admin-lead">{page.deploy.lead}</p>
              <p className="admin-lead">{page.deploy.lead2}</p>
            </div>
            <div className="admin-right">
              <BlogBlockView
                block={{
                  type: "terminal",
                  title: page.deploy.terminalTitle,
                  caption: page.deploy.caption,
                  lines: [
                    { kind: "cmd", text: "alepha deploy" },
                    {
                      kind: "dim",
                      text: "  ssh host bay apps deploy -    artifact on stdin",
                    },
                    { kind: "out", text: "  unpack     manifest.json" },
                    {
                      kind: "out",
                      text: "  provision  database, APP_SECRET, .env",
                    },
                    {
                      kind: "out",
                      text: "  start      beside the running release",
                    },
                    { kind: "out", text: "  health     GET /health, ready" },
                    { kind: "ok", text: "  switch     traffic moved" },
                    {
                      kind: "dim",
                      text: "  watch      2 minutes, rollback if it dies",
                    },
                    { kind: "ok", text: "  https://myapp.example.com" },
                  ],
                }}
              />
            </div>
          </div>
        </div>
      </section>

      {/* 3 - operate it over SSH (plain) */}
      <section id="bay-console" className="home-block home-section">
        <div className="container-wide container">
          <div className="section-head">
            <h2 className="section-title">{copy.bayPage.consoleTitle}</h2>
            <p className="section-sub">{copy.bayPage.consoleSub}</p>
          </div>

          <div className="eco-showcase-wrap eco-console-wrap">
            <Segmented
              aria-label={"Bay commands"}
              className="mx-auto h-auto! max-w-full flex-wrap font-mono"
              options={VIEWS.map((key) => ({
                value: key,
                label: copy.bayPage.views[key].label,
              }))}
              value={view}
              onChange={(value) => setView(value as BayViewKey)}
            />

            <div id="bay-console-panel" className="eco-artifact-pane">
              <div className="eco-artifact-head">
                <span className="eco-artifact-filename">
                  ssh root@host.example.app
                </span>
                <span className="eco-tok-muted">npm package on bun</span>
              </div>

              <div className="eco-structured-term">
                {CONSOLE[view].map(({ cmd, columns, rows }) => (
                  <Fragment key={cmd}>
                    <div className="eco-term-cmd-line">
                      <span className="eco-tok-prompt">$</span>
                      <span className="eco-tok-bright">{cmd}</span>
                    </div>
                    <div className={cn("eco-term-table", columns)}>
                      {rows.map((row) => (
                        <div key={row[0]} className="eco-term-row">
                          {row.map((cell, i) => (
                            <span
                              key={cell}
                              className={
                                row.length === 1 || LIVE.has(cell)
                                  ? "eco-tok-ok"
                                  : i === 0
                                    ? "eco-tok-cyan"
                                    : undefined
                              }
                            >
                              {cell}
                            </span>
                          ))}
                        </div>
                      ))}
                    </div>
                  </Fragment>
                ))}
              </div>
            </div>

            <p className="admin-caption">{currentView.caption}</p>
          </div>
        </div>
      </section>

      {/* 4 - nothing to break into (alt) */}
      <section
        id="bay-security"
        className="home-block home-section home-section-alt"
      >
        <div className="container-wide container">
          <div className="admin-layout">
            <div className="admin-left">
              <h2 className="section-title">{copy.bayPage.securityTitle}</h2>
              <p className="admin-lead">{copy.bayPage.securityLead}</p>
            </div>

            <div className="admin-right">
              <dl className="eco-ledger eco-ledger-boxed">
                {copy.bayPage.securityRows.map((row) => (
                  <div key={row.label} className="eco-ledger-row">
                    <dt className="eco-ledger-head">
                      <span className="eco-ledger-term eco-ledger-bay">
                        {row.label}
                      </span>
                      <code className="eco-ledger-code">{row.value}</code>
                    </dt>
                    <dd className="eco-ledger-detail">{row.detail}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </div>
        </div>
      </section>

      {/* 5 - services beside the apps (plain) */}
      <section id="bay-stacks" className="home-block home-section">
        <div className="container-wide container">
          <div className="admin-layout is-reversed">
            <div className="admin-left">
              <h2 className="section-title">{page.stacks.title}</h2>
              <p className="admin-lead">{page.stacks.lead}</p>
              <p className="admin-lead">{page.stacks.lead2}</p>
            </div>
            <div className="admin-right">
              <BlogBlockView
                block={{ type: "code", file: "compose.yaml", code: STACK_FILE }}
              />
              <p className="admin-caption">{page.stacks.caption}</p>
            </div>
          </div>
        </div>
      </section>

      {/* 6 - Lore, if you want it (alt) */}
      <section
        id="bay-lore"
        className="home-block home-section home-section-alt"
      >
        <div className="container-wide container">
          <div className="section-head">
            <h2 className="section-title">{page.lore.title}</h2>
            <p className="section-sub">{page.lore.sub}</p>
          </div>

          <div className="agent-grid">
            <AgentStation
              title={page.lore.enrollTitle}
              note={page.lore.enrollNote}
            >
              <pre className="agent-term">
                <span className="agent-term-cmd">
                  {
                    "$ curl -sSL https://alepha.dev/bay/install.sh \\\n  | sudo LORE_URL=https://lore.alepha.app \\\n    LORE_TOKEN=mch_enr_... sh"
                  }
                </span>
              </pre>
            </AgentStation>

            <AgentStation
              title={page.lore.verbsTitle}
              note={page.lore.verbsNote}
            >
              <ul className="eco-points">
                {page.lore.verbs.map((verb) => (
                  <li key={verb}>
                    <span className="eco-points-mark" aria-hidden="true">
                      {"▸"}
                    </span>
                    {verb}
                  </li>
                ))}
                <li className="text-muted-foreground">{page.lore.verbsMore}</li>
              </ul>
            </AgentStation>

            <AgentStation title={page.lore.jobsTitle} note={page.lore.jobsNote}>
              <pre className="agent-term">
                <span className="agent-term-cmd">$ sudo bay jobs setup</span>
              </pre>
            </AgentStation>

            <AgentStation
              title={page.lore.inventoryTitle}
              note={page.lore.inventoryNote}
            >
              <ul className="eco-points">
                {page.lore.inventory.map((item) => (
                  <li key={item}>
                    <span className="eco-points-mark" aria-hidden="true">
                      {"●"}
                    </span>
                    {item}
                  </li>
                ))}
              </ul>
            </AgentStation>
          </div>
        </div>
      </section>

      {/* 7 - install it (plain) */}
      <section id="bay-install" className="home-block home-section">
        <div className="proof-cta container">
          <h2 className="section-title">{page.closingTitle}</h2>

          <CopyCommand command={page.installCmd} />

          <p className="proof-license">{page.closingSub}</p>

          <div className="eco-hero-actions">
            <CtaButton href="/bay/docs/guides-installation" tone="bay">
              {page.installGuideCta}
              <IconArrowRight data-icon="inline-end" />
            </CtaButton>
            <CtaButton href="/bay/docs/guides-cli-reference" tone="ghost">
              {page.cliRefCta}
              <IconBook data-icon="inline-end" />
            </CtaButton>
          </div>

          <div className="proof-links flex gap-6">
            <a
              href="https://github.com/alepha-dev/alepha"
              target="_blank"
              rel="noopener noreferrer"
              className="footer-link flex items-center gap-2"
            >
              <IconBrandGithub size={18} aria-hidden="true" />
              <span>GitHub</span>
            </a>
          </div>
        </div>
      </section>

      <EcosystemFooter />
    </div>
  );
};

export default BayHome;
