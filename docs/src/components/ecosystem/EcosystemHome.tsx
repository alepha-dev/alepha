import EcosystemFooter from "../layout/EcosystemFooter.tsx";
import EcosystemBentoSection from "./EcosystemBentoSection.tsx";
import EcosystemHero from "./EcosystemHero.tsx";

/**
 * Ecosystem front page (`/`, `/fr`): the Alepha hero, then the calm
 * Apple-style product bento (`Framework`, `Lore`, `Bay`), then the footer.
 */
const EcosystemHome = () => {
  return (
    <div className="terminal-page eco-page">
      <EcosystemHero />
      <EcosystemBentoSection />
      <EcosystemFooter />
    </div>
  );
};

export default EcosystemHome;
