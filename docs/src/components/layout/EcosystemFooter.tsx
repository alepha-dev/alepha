import { Link } from "alepha/react/router";

import { useSiteCopy } from "../../i18n/useSiteCopy.ts";

/**
 * Calm product footer replacing the fixed IDE status bar outside documentation
 * views.
 */
const EcosystemFooter = () => {
  const { copy } = useSiteCopy();

  return (
    <footer className="eco-footer">
      <div className="eco-footer-inner container-wide container">
        <div className="eco-footer-brand">
          <Link href="/" className="eco-brand">
            <img src="/logo.svg" alt="Alepha" width={24} height={24} />
            <span className="eco-brand-name">Alepha</span>
          </Link>
          <p className="eco-footer-tagline">{copy.footer.tagline}</p>
          <p className="eco-footer-license">{copy.footer.license}</p>
        </div>

        <div className="eco-footer-cols">
          <div className="eco-footer-col">
            <div className="eco-footer-heading">
              {copy.footer.columns.suite}
            </div>
            <Link href="/" className="eco-footer-link">
              Alepha
            </Link>
            <Link href="/framework" className="eco-footer-link">
              Alepha Framework
            </Link>
            <Link href="/lore" className="eco-footer-link">
              Alepha Lore
            </Link>
            <Link href="/bay" className="eco-footer-link">
              Alepha Bay
            </Link>
          </div>

          <div className="eco-footer-col">
            <div className="eco-footer-heading">
              {copy.footer.columns.resources}
            </div>
            <Link href="/docs/guides-introduction" className="eco-footer-link">
              {copy.nav.docs}
            </Link>
            <Link href="/blog" className="eco-footer-link">
              {copy.nav.blog}
            </Link>
            <Link href="/changelog" className="eco-footer-link">
              {copy.nav.changelog}
            </Link>
            <a href="/llms.txt" className="eco-footer-link">
              llms.txt
            </a>
          </div>

          <div className="eco-footer-col">
            <div className="eco-footer-heading">
              {copy.footer.columns.community}
            </div>
            <a
              href="https://github.com/alepha-dev/alepha"
              target="_blank"
              rel="noopener noreferrer"
              className="eco-footer-link"
            >
              GitHub
            </a>
            <a
              href="https://www.npmjs.com/package/alepha"
              target="_blank"
              rel="noopener noreferrer"
              className="eco-footer-link"
            >
              npm
            </a>
            <a
              href="https://lore.alepha.app"
              target="_blank"
              rel="noopener noreferrer"
              className="eco-footer-link"
            >
              lore.alepha.app
            </a>
          </div>
        </div>
      </div>
    </footer>
  );
};

export default EcosystemFooter;
