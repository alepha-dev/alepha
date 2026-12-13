import { Segmented } from "@alepha/ui";
import {
  IconArrowRight,
  IconBook,
  IconBrandGithub,
  IconShieldLock,
} from "@tabler/icons-react";
import { useState } from "react";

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
                <span className="eco-tok-muted">go static binary</span>
              </div>

              {view === "status" ? (
                <div className="eco-structured-term">
                  <div className="eco-term-cmd-line">
                    <span className="eco-tok-prompt">$</span>
                    <span className="eco-tok-bright">bay status</span>
                  </div>
                  <div className="eco-term-table">
                    <div className="eco-term-row eco-term-head-row">
                      <span>INSTANCE</span>
                      <span>SLICE</span>
                      <span>STATE</span>
                      <span>MEM / CAP</span>
                    </div>
                    <div className="eco-term-row">
                      <span className="eco-tok-cyan">acme/production</span>
                      <span>node 24</span>
                      <span className="eco-tok-ok">● serving</span>
                      <span>92M / 512M</span>
                    </div>
                    <div className="eco-term-row">
                      <span className="eco-tok-cyan">acme/staging</span>
                      <span>bun 1.3</span>
                      <span className="eco-tok-ok">● serving</span>
                      <span>64M / 512M</span>
                    </div>
                    <div className="eco-term-row">
                      <span className="eco-tok-cyan">lore/production</span>
                      <span>node 24</span>
                      <span className="eco-tok-ok">● serving</span>
                      <span>118M / 1G</span>
                    </div>
                  </div>
                  <div className="eco-term-meta-line">
                    {
                      "TLS CertMagic valid · /run/bay/control.sock 0660 · 0 restarts"
                    }
                  </div>
                </div>
              ) : view === "backups" ? (
                <div className="eco-structured-term">
                  <div className="eco-term-cmd-line">
                    <span className="eco-tok-prompt">$</span>
                    <span className="eco-tok-bright">
                      bay backup verify --all
                    </span>
                  </div>
                  <div className="eco-term-table">
                    <div className="eco-term-row eco-term-head-row">
                      <span>INSTANCE</span>
                      <span>DATABASES</span>
                      <span>SHA-256</span>
                      <span>SQLITE CHECK</span>
                    </div>
                    <div className="eco-term-row">
                      <span className="eco-tok-cyan">acme/production</span>
                      <span>2 files</span>
                      <span className="eco-tok-ok">verified</span>
                      <span>ok (48 tables)</span>
                    </div>
                    <div className="eco-term-row">
                      <span className="eco-tok-cyan">acme/staging</span>
                      <span>1 file</span>
                      <span className="eco-tok-ok">verified</span>
                      <span>ok (48 tables)</span>
                    </div>
                    <div className="eco-term-row">
                      <span className="eco-tok-cyan">lore/production</span>
                      <span>1 file</span>
                      <span className="eco-tok-ok">verified</span>
                      <span>ok (31 tables)</span>
                    </div>
                  </div>
                  <div className="eco-term-meta-line">
                    {
                      "Streamed from S3 and opened cleanly without stopping apps"
                    }
                  </div>
                </div>
              ) : (
                <div className="eco-structured-term">
                  <div className="eco-term-cmd-line">
                    <span className="eco-tok-prompt">$</span>
                    <span className="eco-tok-bright">bay status --jobs</span>
                  </div>
                  <div className="eco-term-table">
                    <div className="eco-term-row eco-term-head-row">
                      <span>JOB</span>
                      <span>USER</span>
                      <span>ROOTFS</span>
                      <span>RESULT</span>
                    </div>
                    <div className="eco-term-row">
                      <span className="eco-tok-cyan">job_01j9x8k2</span>
                      <span>uid 994</span>
                      <span>read-only</span>
                      <span className="eco-tok-ok">exit 0 (18.4s)</span>
                    </div>
                    <div className="eco-term-row">
                      <span className="eco-tok-cyan">worker pool</span>
                      <span>uid 994</span>
                      <span>read-only</span>
                      <span>3 idle slots</span>
                    </div>
                    <div className="eco-term-row">
                      <span className="eco-tok-cyan">lore connector</span>
                      <span>bay</span>
                      <span>unix-only</span>
                      <span className="eco-tok-ok">● connected</span>
                    </div>
                  </div>
                  <div className="eco-term-meta-line">
                    {
                      "Isolated workspace · zero access to /run/bay/control.sock"
                    }
                  </div>
                </div>
              )}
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
                    "$ curl -sSL https://alepha.dev/bay/install.sh \\\n  | sudo LORE_URL=https://lore.alepha.app \\\n    LORE_ESTATE_SECRET=est_... sh"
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
