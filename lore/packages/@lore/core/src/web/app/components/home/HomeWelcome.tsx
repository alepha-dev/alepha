import { useI18n } from "alepha/react/i18n";
import { BellRing, Bot, MessagesSquare, Server } from "lucide-react";

import LegalFooter from "../legal/LegalFooter.tsx";
import LegalLinks from "../legal/LegalLinks.tsx";
import LoreLogoAnimated from "../shared/LoreLogoAnimated.tsx";
import HomeWelcomeCorners from "./HomeWelcomeCorners.tsx";
import HomeWelcomeCta, { type HomeWelcomeCtaProps } from "./HomeWelcomeCta.tsx";
import HomeWelcomeFeature from "./HomeWelcomeFeature.tsx";
import HomeWelcomeHeader from "./HomeWelcomeHeader.tsx";
import HomeWelcomePillar from "./HomeWelcomePillar.tsx";

export interface HomeWelcomeProps {
  cta: Omit<HomeWelcomeCtaProps, "block">;
}

/**
 * What a visitor with no project sees on Home: the signed-out stranger and
 * the brand-new account. It is the only page that says what Lore is, so it
 * says it as four pillars, Plan, Remember, Build and Ship (#E162), and never
 * in the internal vocabulary (no "quest" here).
 *
 * It is ruled like the board (`HomeBoard`): two rails down the full height
 * at the gutters, a line under the header and one above the footer. The
 * pillars are a band ruled rail to rail; under them, a thinner band of small
 * features that are not modules, one under each pillar: Agents under Plan,
 * Notifications under Remember, Chat under Build, Self-hosting under Ship.
 * Each links to its guide, as each pillar does, and the column lines run on
 * down to the footer. On a phone the pillars stack, and the button moves to a
 * bar pinned to the bottom of the screen.
 */
const HomeWelcome = (props: HomeWelcomeProps) => {
  const { tr } = useI18n();

  return (
    <div className="relative flex h-svh flex-col">
      <div
        aria-hidden
        className="bg-border pointer-events-none absolute inset-y-0 left-4 z-20 w-px"
      />
      <div
        aria-hidden
        className="bg-border pointer-events-none absolute inset-y-0 right-4 z-20 w-px"
      />
      <HomeWelcomeHeader />
      <main className="lore-page-dots bg-background mx-4 flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div className="mx-auto flex w-full max-w-5xl flex-col items-center gap-4 px-4 pt-10 pb-10 text-center md:flex-row md:gap-12 md:px-8 md:pt-16 md:pb-14 md:text-left">
          <LoreLogoAnimated follow className="size-36 shrink-0 md:size-60" />
          <div className="flex flex-col items-center gap-4 md:items-start">
            {/*
              The headline catches the light: full foreground at the top,
              falling to 65% at the foot, tightly tracked.
            */}
            <h1 className="from-foreground to-foreground/65 bg-linear-to-b bg-clip-text pb-1 text-3xl font-semibold tracking-[-0.03em] text-balance text-transparent md:text-5xl">
              {tr("home.welcome.title")}
            </h1>
            <p className="text-muted-foreground max-w-xl text-base text-balance md:text-lg">
              {tr("home.welcome.subtitle")}
            </p>
            <div className="mt-2 hidden md:block">
              <HomeWelcomeCta {...props.cta} />
            </div>
          </div>
        </div>
        <div className="relative shrink-0">
          {/*
          The band: a rule above and below it from rail to rail, and the
          four cells between column rules.
        */}
          <div className="shrink-0 border-y">
            <div className="divide-border mx-auto grid max-w-5xl divide-y border-x md:grid-cols-4 md:divide-x md:divide-y-0">
              <HomeWelcomePillar
                pillar="plan"
                title={tr("home.pillar.plan.title")}
                description={tr("home.pillar.plan.description")}
                href={`${HomeWelcome.docs}/docs/plan-quests`}
              />
              <HomeWelcomePillar
                pillar="remember"
                title={tr("home.pillar.remember.title")}
                description={tr("home.pillar.remember.description")}
                href={`${HomeWelcome.docs}/docs/remember-folios`}
              />
              <HomeWelcomePillar
                pillar="build"
                title={tr("home.pillar.build.title")}
                description={tr("home.pillar.build.description")}
                href={`${HomeWelcome.docs}/docs/build-repositories`}
              />
              <HomeWelcomePillar
                pillar="ship"
                title={tr("home.pillar.ship.title")}
                description={tr("home.pillar.ship.description")}
                href={`${HomeWelcome.docs}/docs/ship-instances`}
              />
            </div>
          </div>
          <div className="shrink-0 border-b">
            <div className="divide-border mx-auto grid max-w-5xl divide-y border-x md:grid-cols-4 md:divide-x md:divide-y-0">
              <HomeWelcomeFeature
                icon={Bot}
                title={tr("home.feature.agents.title")}
                description={tr("home.feature.agents.description")}
                href={`${HomeWelcome.docs}/docs/agents-connecting`}
              />
              <HomeWelcomeFeature
                icon={BellRing}
                title={tr("home.feature.notifications.title")}
                description={tr("home.feature.notifications.description")}
                href={`${HomeWelcome.docs}/docs/project-notifications`}
              />
              <HomeWelcomeFeature
                icon={MessagesSquare}
                title={tr("home.feature.chat.title")}
                description={tr("home.feature.chat.description")}
                href={`${HomeWelcome.docs}/docs/project-chat`}
              />
              <HomeWelcomeFeature
                icon={Server}
                title={tr("home.feature.selfHost.title")}
                description={tr("home.feature.selfHost.description")}
                href={`${HomeWelcome.docs}/docs/start-self-hosting`}
              />
            </div>
          </div>
          <HomeWelcomeCorners />
        </div>
        {/*
          The column rules carried on below the band to the footer, from
          `md` up. On a phone this is the room the pinned button needs.
        */}
        <div
          aria-hidden
          className="divide-border mx-auto grid min-h-44 w-full max-w-5xl flex-1 md:min-h-16 md:grid-cols-4 md:divide-x md:border-x"
        >
          <div />
          <div className="max-md:hidden" />
          <div className="max-md:hidden" />
          <div className="max-md:hidden" />
        </div>
      </main>
      {/*
        On a phone the button is pinned over the bottom of the screen, so the
        legal links move into its bar rather than sit under it.
      */}
      <LegalFooter className="max-md:hidden" />
      <div className="chrome fixed inset-x-0 bottom-0 z-40 border-t p-4 pb-[max(1rem,env(safe-area-inset-bottom))] backdrop-blur md:hidden">
        <HomeWelcomeCta {...props.cta} block />
        <LegalLinks className="justify-center pt-3" />
      </div>
    </div>
  );
};

/**
 * Lore's documentation site.
 */
HomeWelcome.docs = "https://alepha.dev/lore";

export default HomeWelcome;
