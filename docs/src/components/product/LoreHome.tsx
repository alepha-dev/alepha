import {
  IconBook,
  IconBrandGithub,
  IconExternalLink,
} from "@tabler/icons-react";

import { useSiteCopy } from "../../i18n/useSiteCopy.ts";
import AgentStation from "../home/AgentStation.tsx";
import CopyCommand from "../home/CopyCommand.tsx";
import ScrollButton from "../home/ScrollButton.tsx";
import ShotTour from "../home/ShotTour.tsx";
import EcosystemFooter from "../layout/EcosystemFooter.tsx";
import ProductShader from "../shaders/ProductShader.tsx";
import CtaButton from "../shared/CtaButton.tsx";
import LoreFairy from "../shared/fairy/LoreFairy.tsx";

/** Every Lore capture is a 1440 by 900 page, in both themes. */
const SHOT = { width: 1440, height: 900 } as const;

const shot = (name: string) => `/screenshots/lore/${name}`;

/**
 * Lore's product page, built like the framework's: the hero, then one idea per
 * screen, the backgrounds taking turns, and one command to finish.
 *
 * Every screen shown is a real capture of Lore (`public/screenshots/lore`),
 * and every claim is one the Lore docs make.
 */
const LoreHome = () => {
  const { copy } = useSiteCopy();
  const page = copy.lorePage;

  return (
    <div className="terminal-page grid-bg home-snap eco-page docs-accent-lore">
      {/* 1 - the product (plain) */}
      <section id="lore-hero" className="home-block eco-hero">
        <ProductShader variant="lore" className="eco-hero-shader" />

        <div className="eco-hero-center container">
          <div className="eco-lore-emblem eco-product-emblem">
            <LoreFairy
              follow
              look="around"
              className="eco-lore-emblem-canvas"
              label="Alepha Lore"
            />
          </div>

          {/* As on the framework page, the emblem is the headline: the name
              and the tagline stay in the `h1` for search and screen readers. */}
          <h1 className="sr-only">
            {page.heroTitle}. {page.heroSub}
          </h1>

          <p className="hero-lead hero-lead-wide">{page.heroLead}</p>

          <div className="eco-hero-cmd">
            <CopyCommand command={page.selfHostCmd} />
          </div>

          <div className="eco-hero-actions">
            <CtaButton href="https://lore.alepha.app" tone="lore">
              {page.tryCta}
              <IconExternalLink data-icon="inline-end" />
            </CtaButton>

            <CtaButton href="/lore/docs/start-introduction" tone="ghost">
              {page.docsCta}
              <IconBook data-icon="inline-end" />
            </CtaButton>
          </div>
        </div>

        <ScrollButton targetId="lore-plan" />
      </section>

      {/* 2 - plan the work (alt) */}
      <ShotTour
        id="lore-plan"
        alt
        title={page.plan.title}
        shots={[
          { base: shot("board"), ...page.plan.shots.board },
          { base: shot("quests"), ...page.plan.shots.quests },
          { base: shot("quest"), ...page.plan.shots.quest },
          { base: shot("epic"), ...page.plan.shots.epic },
          { base: shot("releases"), ...page.plan.shots.releases },
        ]}
        label={page.plan.label}
        altPrefix="Alepha Lore"
        {...SHOT}
      >
        <p className="admin-lead">{page.plan.lead}</p>
        <p className="admin-lead">{page.plan.lead2}</p>
      </ShotTour>

      {/* 3 - the project's memory (plain) */}
      <ShotTour
        id="lore-remember"
        reverse
        title={page.remember.title}
        shots={[
          { base: shot("folios"), ...page.remember.shots.folios },
          { base: shot("folio-table"), ...page.remember.shots.table },
          { base: shot("folio-calendar"), ...page.remember.shots.calendar },
          {
            base: shot("requirements-matrix"),
            ...page.remember.shots.matrix,
          },
        ]}
        label={page.remember.label}
        altPrefix="Alepha Lore"
        {...SHOT}
      >
        <p className="admin-lead">{page.remember.lead}</p>
        <p className="admin-lead">{page.remember.lead2}</p>
      </ShotTour>

      {/* 4 - agents on the same queue (alt) */}
      <section
        id="lore-agents"
        className="home-block home-section home-section-alt"
      >
        <div className="container-wide container">
          <div className="section-head">
            <h2 className="section-title">{page.agents.title}</h2>
            <p className="section-sub">{page.agents.sub}</p>
          </div>

          <div className="agent-grid">
            <AgentStation
              title={page.agents.connectTitle}
              note={page.agents.connectNote}
            >
              <pre className="agent-term">
                <span className="agent-term-cmd">
                  {
                    "$ claude mcp add --transport http \\\n    lore https://lore.alepha.app/mcp"
                  }
                </span>
              </pre>
            </AgentStation>

            <AgentStation
              title={page.agents.limitsTitle}
              note={page.agents.limitsNote}
            >
              <ul className="eco-points">
                {page.agents.limits.map((limit) => (
                  <li key={limit}>
                    <span className="eco-points-mark is-no" aria-hidden="true">
                      {"✕"}
                    </span>
                    {limit}
                  </li>
                ))}
              </ul>
            </AgentStation>

            <AgentStation
              title={page.agents.cliTitle}
              note={page.agents.cliNote}
            >
              <pre className="agent-term">
                <span className="agent-term-cmd">$ lore login</span>
                {"\n"}
                <span className="agent-term-cmd">$ lore project context</span>
                {"\n"}
                <span className="agent-term-cmd">
                  $ lore quest list --status in_progress
                </span>
                {
                  "\n  #412  Retry webhook backoff       high    api\n  #418  Offline cart sync conflict  medium  web"
                }
              </pre>
            </AgentStation>

            <AgentStation
              title={page.agents.jobsTitle}
              note={page.agents.jobsNote}
            >
              <ul className="eco-points">
                {page.agents.jobs.map((job) => (
                  <li key={job}>
                    <span className="eco-points-mark" aria-hidden="true">
                      {"▶"}
                    </span>
                    {job}
                  </li>
                ))}
              </ul>
            </AgentStation>
          </div>
        </div>
      </section>

      {/* 5 - production feeds the backlog (plain) */}
      <ShotTour
        id="lore-ship"
        title={page.ship.title}
        shots={[
          { base: shot("errors"), ...page.ship.shots.errors },
          { base: shot("error-thread"), ...page.ship.shots.thread },
          { base: shot("healthchecks"), ...page.ship.shots.healthchecks },
          { base: shot("app-analytics"), ...page.ship.shots.analytics },
          { base: shot("feedback-inbox"), ...page.ship.shots.feedback },
        ]}
        label={page.ship.label}
        altPrefix="Alepha Lore"
        {...SHOT}
      >
        <p className="admin-lead">{page.ship.lead}</p>
        <p className="admin-lead">{page.ship.lead2}</p>
      </ShotTour>

      {/* 6 - run it yourself (alt) */}
      <section
        id="lore-run"
        className="home-block home-section home-section-alt"
      >
        <div className="proof-cta container">
          <h2 className="section-title">{page.closingTitle}</h2>

          <CopyCommand command={page.selfHostCmd} />

          <p className="proof-license">{page.closingSub}</p>

          <div className="eco-hero-actions">
            <CtaButton href="https://lore.alepha.app" tone="lore">
              {page.tryCta}
              <IconExternalLink data-icon="inline-end" />
            </CtaButton>
            <CtaButton href="/lore/docs/start-self-hosting" tone="ghost">
              {page.selfHostCta}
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

export default LoreHome;
