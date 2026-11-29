import { IconChevronRight } from "@tabler/icons-react";
import { useAlepha } from "alepha/react";
import { Link } from "alepha/react/router";

import { useSiteCopy } from "../../i18n/useSiteCopy.ts";
import { getBlogArticles } from "../blog/blogData.ts";
import BayEmblem from "../shared/BayEmblem.tsx";
import LoreFairy from "../shared/fairy/LoreFairy.tsx";
import FrameworkEmblem from "../shared/FrameworkEmblem.tsx";

/**
 * Full-bleed Apple-style presentation slabs for `alepha.dev`:
 * zero narrow container, edge-to-edge monumental product blocks separated by
 * crisp 12px gutters, pill CTAs, and large luminous sibling emblems.
 */
const EcosystemBentoSection = () => {
  const alepha = useAlepha();
  const { copy } = useSiteCopy();
  const learnMore = "Learn more";
  const docsLabel = copy.nav.docs;
  const shortVersion = String(alepha.meta.version || "0.40.0").split("-")[0];
  const latestPost = getBlogArticles()[0];

  return (
    <section id="suite" className="home-block eco-apple-page">
      {/* Full-Bleed Hero Slab: Framework */}
      <article className="eco-apple-slab eco-apple-slab-hero eco-apple-framework">
        <div className="eco-apple-copy">
          <h2 className="eco-apple-title eco-apple-title-hero">Framework</h2>
          <p className="eco-apple-sub eco-apple-sub-hero">
            {copy.spotFramework.title}
          </p>
          <p className="eco-apple-body">{copy.spotFramework.lead}</p>
          <div className="eco-apple-actions">
            <Link
              href="/framework"
              className="eco-apple-pill eco-apple-pill-framework"
            >
              {learnMore}
            </Link>
            <Link
              href="/docs/guides-introduction"
              className="eco-apple-pill eco-apple-pill-ghost"
            >
              {docsLabel}
            </Link>
          </div>
        </div>

        <div className="eco-apple-stage eco-apple-stage-hero">
          <FrameworkEmblem size={264} follow />
        </div>
      </article>

      {/* Edge-to-Edge 50/50 Split Slabs: Lore & Bay */}
      <div className="eco-apple-grid">
        <article className="eco-apple-slab eco-apple-slab-half eco-apple-lore">
          <div className="eco-apple-copy">
            <h2 className="eco-apple-title">Lore</h2>
            <p className="eco-apple-sub">
              {copy.nav.productsList.lore.tagline}
            </p>
            <div className="eco-apple-actions">
              <Link href="/lore" className="eco-apple-pill eco-apple-pill-lore">
                {learnMore}
              </Link>
              <a
                href="https://lore.alepha.app"
                target="_blank"
                rel="noopener noreferrer"
                className="eco-apple-pill eco-apple-pill-ghost"
              >
                lore.alepha.app
              </a>
            </div>
          </div>

          <div className="eco-apple-stage">
            <LoreFairy
              follow
              look="around"
              className="eco-apple-fairy"
              label="Alepha Lore"
            />
          </div>
        </article>

        <article className="eco-apple-slab eco-apple-slab-half eco-apple-bay">
          <div className="eco-apple-copy">
            <h2 className="eco-apple-title">Bay</h2>
            <p className="eco-apple-sub">{copy.nav.productsList.bay.tagline}</p>
            <div className="eco-apple-actions">
              <Link href="/bay" className="eco-apple-pill eco-apple-pill-bay">
                {learnMore}
              </Link>
              <Link
                href="/bay/docs/guides-introduction"
                className="eco-apple-pill eco-apple-pill-ghost"
              >
                {docsLabel}
              </Link>
            </div>
          </div>

          <div className="eco-apple-stage">
            <BayEmblem size={216} follow />
          </div>
        </article>
      </div>

      {/* Quiet full-bleed weekly ribbon */}
      {/* Two blocks on the Lore and Bay grid: the latest release, the latest post. */}
      <div className="eco-apple-grid">
        <Link href="/changelog" className="eco-apple-ribbon eco-whatsnew-link">
          <span className="eco-pulse-dot" aria-hidden="true" />
          <span className="eco-whatsnew-ver">v{shortVersion}</span>
          <span>{"Latest release notes"}</span>
          <IconChevronRight size={15} />
        </Link>

        <Link
          href={`/blog/${latestPost.slug}`}
          className="eco-apple-ribbon eco-whatsnew-link"
        >
          <span className="eco-whatsnew-tag">{copy.nav.blog}</span>
          <span className="eco-whatsnew-title">{latestPost.title}</span>
          <IconChevronRight size={15} />
        </Link>
      </div>
    </section>
  );
};

export default EcosystemBentoSection;
