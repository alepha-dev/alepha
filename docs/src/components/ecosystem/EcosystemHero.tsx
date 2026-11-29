import type { CSSProperties } from "react";

import { useSiteCopy } from "../../i18n/useSiteCopy.ts";
import AlephaLogoAnimated from "./AlephaLogoAnimated.tsx";
import { wordmarkTexture } from "./wordmarkTexture.ts";

/**
 * The first screen of alepha.dev, a block of its own: a lockup of the leaf
 * beside the ALEPHA wordmark and the one line for all three products. Stacked
 * and centred on a phone.
 */
const EcosystemHero = () => {
  const { copy } = useSiteCopy();
  return (
    <section className="eco-suite-hero" aria-labelledby="eco-suite-hero-title">
      <div className="eco-suite-hero-glow" aria-hidden="true" />
      <div className="eco-suite-hero-lockup">
        <AlephaLogoAnimated size={180} className="eco-suite-hero-logo" />
        <div className="eco-suite-hero-words">
          <h1 id="eco-suite-hero-title" className="eco-suite-hero-title">
            {/* One span per letter: each wears its own leaves of the logo,
                and they come up one after another, left to right. */}
            {copy.nav.suiteName.split("").map((letter, index) => (
              <span
                key={index}
                style={
                  {
                    backgroundImage: wordmarkTexture(index),
                    "--letter": `${index}`,
                  } as CSSProperties
                }
              >
                {letter}
              </span>
            ))}
          </h1>
          <p className="eco-suite-hero-lead">{copy.suiteHero.lead}</p>
        </div>
      </div>
    </section>
  );
};

export default EcosystemHero;
