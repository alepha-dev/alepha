import { useSiteCopy } from "../../i18n/useSiteCopy.ts";
import AlephaLogoAnimated from "./AlephaLogoAnimated.tsx";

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
            {/* One span per letter, so each takes its own green of the logo. */}
            {copy.nav.suiteName.split("").map((letter, index) => (
              <span key={index}>{letter}</span>
            ))}
          </h1>
          <p className="eco-suite-hero-lead">{copy.suiteHero.lead}</p>
        </div>
      </div>
    </section>
  );
};

export default EcosystemHero;
