import { IconArrowRight, IconBook } from "@tabler/icons-react";

import CtaButton from "../shared/CtaButton.tsx";
import FrameworkEmblem from "../shared/FrameworkEmblem.tsx";
import CopyCommand from "./CopyCommand.tsx";
import LightPillar from "./LightPillar.tsx";
import ScrollButton from "./ScrollButton.tsx";

const HeroSection = () => {
  return (
    <section id="hero" className="home-block hero-section container">
      <div className={"light-pillar"}>
        <LightPillar
          intensity={1}
          noiseIntensity={0.7}
          rotationSpeed={0.1}
          glowAmount={0.001}
          pillarRotation={150}
          pillarHeight={1}
        />
      </div>

      <div className="hero-centered">
        {/* The logo IS the headline. No wordmark: the name is carried by the
            image's alt text, so the page still has a real `h1` for search and
            screen readers without printing it on screen. */}
        <h1 className="hero-brand" aria-label="Alepha">
          <span className="sr-only">Alepha</span>
          <FrameworkEmblem size={220} className="hero-emblem" />
        </h1>

        <p className="hero-lead hero-lead-wide">
          Alepha is a full-stack{" "}
          <a
            href="https://www.typescriptlang.org"
            target="_blank"
            rel="noopener noreferrer"
            className="hero-lead-link"
          >
            TypeScript
          </a>{" "}
          framework that starts with one route. One small surface of typed
          primitives covers the server, the database, auth, background work and{" "}
          <a
            href="https://react.dev"
            target="_blank"
            rel="noopener noreferrer"
            className="hero-lead-link"
          >
            React
          </a>
          , so a hello world on a free tier and a large distributed system are
          the same code with different infrastructure underneath.
        </p>

        <CopyCommand command="npx alepha@latest init my-app" />

        <div className="hero-buttons flex flex-wrap gap-4">
          <CtaButton href="/docs/guides-getting-started" tone="brand">
            Get Started
            <IconArrowRight data-icon="inline-end" />
          </CtaButton>
          <CtaButton href="/docs/guides-introduction" tone="ghost">
            Why Alepha
            <IconBook data-icon="inline-end" />
          </CtaButton>
        </div>
      </div>

      {/* Unlabelled on purpose: the bouncing chevron is the affordance, and any
          word here either names block 2 (stale the moment the order changes) or
          repeats the two CTAs above. Its accessible name comes from the
          component's aria-label, so dropping the text costs nothing. */}
      <ScrollButton targetId="seam" />
    </section>
  );
};

export default HeroSection;
