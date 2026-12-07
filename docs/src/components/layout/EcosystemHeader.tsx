import {
  Kbd,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  Button,
} from "@alepha/ui";
import {
  IconArrowUpRight,
  IconBrandGithub,
  IconLayoutSidebar,
  IconMenu2,
  IconMoon,
  IconSearch,
  IconSun,
} from "@tabler/icons-react";
import { Link, useRouterState } from "alepha/react/router";
import { useCallback, useEffect, useState } from "react";

import { useSiteCopy } from "../../i18n/useSiteCopy.ts";
import IconAction from "../shared/IconAction.tsx";
import {
  applyDocsTheme,
  getInitialMode,
  MODE_KEY,
  type Mode,
} from "./docsTheme.ts";

type ActiveProduct = "framework" | "lore" | "bay" | null;

/**
 * Unified two-tier Apple-style navigation bar shared across every page:
 * - Primary bar (54px): Alepha | Framework · Lore · Bay · Blog · Changelog | Icons
 * - Product sub-bar (38px, only inside a product): Overview · Documentation · Quick link
 */
const EcosystemHeader = () => {
  const routerState = useRouterState();
  const { copy } = useSiteCopy();

  const [mobileOpen, setMobileOpen] = useState(false);
  const [isMac, setIsMac] = useState(true);
  const [mode, setMode] = useState<Mode>("dark");

  useEffect(() => {
    // Platform and stored theme exist only in the browser.
    // oxlint-disable-next-line react/set-state-in-effect
    setIsMac(navigator.platform.toLowerCase().includes("mac"));
    const initialMode = getInitialMode();
    setMode(initialMode);
    applyDocsTheme(initialMode);
  }, []);

  const pathname = routerState.url?.pathname || "/";
  // A missing page hydrates the prerendered `/404` shell, which the edge
  // serves for every unknown path: read it as `/404`, or a missing docs URL
  // lights a product the shell did not, and hydration fails (React #418).
  const layer = routerState.layers.slice(-1)[0];
  const canonicalPath = layer?.error ? "/404" : pathname;

  // Close menus when route changes
  const [lastUrl, setLastUrl] = useState(pathname);
  if (pathname !== lastUrl) {
    setLastUrl(pathname);
    setMobileOpen(false);
  }

  const toggleMode = useCallback(() => {
    const nextMode: Mode = mode === "dark" ? "light" : "dark";
    applyDocsTheme(nextMode);
    localStorage.setItem(MODE_KEY, nextMode);
    setMode(nextMode);
  }, [mode]);

  const openSearch = useCallback(() => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "k",
        metaKey: isMac,
        ctrlKey: !isMac,
      }),
    );
  }, [isMac]);

  const isFrameworkDocs =
    canonicalPath.startsWith("/docs") ||
    canonicalPath.startsWith("/framework/docs");
  const isLoreDocs = canonicalPath.startsWith("/lore/docs");
  const isBayDocs = canonicalPath.startsWith("/bay/docs");
  const isDocs = isFrameworkDocs || isLoreDocs || isBayDocs;

  const activeProduct: ActiveProduct =
    canonicalPath === "/framework" || isFrameworkDocs
      ? "framework"
      : canonicalPath === "/lore" || isLoreDocs
        ? "lore"
        : canonicalPath === "/bay" || isBayDocs
          ? "bay"
          : null;

  const navItems = [
    {
      id: "framework",
      label: copy.nav.productsList.framework.short,
      href: "/framework",
      active: activeProduct === "framework",
      accent: "var(--color-framework)",
    },
    {
      id: "lore",
      label: copy.nav.productsList.lore.short,
      href: "/lore",
      active: activeProduct === "lore",
      accent: "var(--color-lore)",
    },
    {
      id: "bay",
      label: copy.nav.productsList.bay.short,
      href: "/bay",
      active: activeProduct === "bay",
      accent: "var(--color-bay)",
    },
    {
      id: "blog",
      label: copy.nav.blog,
      href: "/blog",
      active: canonicalPath.startsWith("/blog"),
      accent: "var(--color-alepha)",
    },
    {
      id: "changelog",
      label: copy.nav.changelog,
      href: "/changelog",
      active: canonicalPath === "/changelog",
      accent: "var(--color-alepha)",
    },
  ];

  const overviewLabel = "Overview";
  const docsLabel = "Documentation";

  const subBarConfig =
    activeProduct === "framework"
      ? {
          name: "Framework",
          accent: "var(--color-framework)",
          overviewHref: "/framework",
          overviewActive: canonicalPath === "/framework",
          docsHref: "/docs/guides-introduction",
          docsActive: isFrameworkDocs,
          extra: { label: "llms.txt", href: "/llms.txt", external: false },
        }
      : activeProduct === "lore"
        ? {
            name: "Lore",
            accent: "var(--color-lore)",
            overviewHref: "/lore",
            overviewActive: canonicalPath === "/lore",
            docsHref: "/lore/docs/start-introduction",
            docsActive: isLoreDocs,
            extra: {
              label: "Self-host",
              href: "/lore/docs/start-self-hosting",
              external: false,
            },
          }
        : activeProduct === "bay"
          ? {
              name: "Bay",
              accent: "var(--color-bay)",
              overviewHref: "/bay",
              overviewActive: canonicalPath === "/bay",
              docsHref: "/bay/docs/guides-introduction",
              docsActive:
                isBayDocs && canonicalPath !== "/bay/docs/guides-cli-reference",
              extra: {
                label: "CLI Reference",
                href: "/bay/docs/guides-cli-reference",
                external: false,
                active: canonicalPath === "/bay/docs/guides-cli-reference",
              },
            }
          : null;

  return (
    <div className="eco-header-shell">
      <header className="eco-header">
        <div className="eco-header-inner">
          {/* Left: Brand */}
          <div className="eco-brand-group">
            <Link
              href="/"
              className={`eco-brand${canonicalPath === "/" ? " is-active" : ""}`}
            >
              <img
                src="/logo.svg"
                alt="Alepha"
                width={26}
                height={26}
                className="eco-brand-logo"
              />
              <span className="eco-brand-name">{copy.nav.suiteName}</span>
            </Link>
          </div>

          {/* Center: 5 calm top-level destinations */}
          <nav className="eco-nav" aria-label="Primary">
            {navItems.map((item) => (
              <Link
                key={item.id}
                href={item.href}
                className={`eco-nav-link${item.active ? " is-active" : ""}`}
                style={
                  item.active
                    ? ({ "--nav-accent": item.accent } as React.CSSProperties)
                    : undefined
                }
              >
                {item.label}
              </Link>
            ))}
          </nav>

          {/* Right: 4 matching icon buttons */}
          <div className="eco-header-right">
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="minimal"
                    size="icon"
                    onClick={openSearch}
                    aria-label={copy.nav.search}
                  />
                }
              >
                <IconSearch />
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {copy.nav.search}
                <Kbd>{isMac ? "⌘K" : "Ctrl K"}</Kbd>
              </TooltipContent>
            </Tooltip>

            <IconAction
              label={copy.nav.githubTitle}
              href="https://github.com/alepha-dev/alepha"
            >
              <IconBrandGithub />
            </IconAction>

            <IconAction
              label={mode === "dark" ? copy.nav.lightMode : copy.nav.darkMode}
              onClick={toggleMode}
            >
              {mode === "dark" ? <IconSun /> : <IconMoon />}
            </IconAction>

            {isDocs ? (
              <IconAction
                label="Toggle docs sidebar"
                className="eco-mobile-only"
                onClick={() =>
                  window.dispatchEvent(new CustomEvent("toggle-mobile-sidebar"))
                }
              >
                <IconLayoutSidebar />
              </IconAction>
            ) : null}

            <IconAction
              label={copy.nav.openMenu}
              className="eco-mobile-only"
              onClick={() => setMobileOpen(true)}
            >
              <IconMenu2 />
            </IconAction>
          </div>
        </div>

        <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
          <SheetContent side="end" className="eco-mobile-sheet">
            <SheetHeader>
              <SheetTitle>{copy.nav.suiteName}</SheetTitle>
            </SheetHeader>
            <nav className="eco-mobile-flat-links" aria-label="Primary">
              {navItems.map((item) => (
                <Link
                  key={item.id}
                  href={item.href}
                  className={`eco-mobile-flat-link${item.active ? " is-active" : ""}`}
                  onClick={() => setMobileOpen(false)}
                >
                  {item.label}
                </Link>
              ))}
            </nav>
          </SheetContent>
        </Sheet>
      </header>

      {/* Product Context Sub-Bar (Apple-style: Overview · Documentation) */}
      {subBarConfig ? (
        <div
          className="eco-subbar"
          role="navigation"
          aria-label={`${subBarConfig.name} navigation`}
        >
          <div className="eco-subbar-inner">
            <div className="eco-subbar-title">
              <span
                className="eco-product-dot"
                style={{ background: subBarConfig.accent }}
              />
              <span>{subBarConfig.name}</span>
            </div>

            <div className="eco-subbar-links">
              <Link
                href={subBarConfig.overviewHref}
                className={`eco-subbar-link${subBarConfig.overviewActive ? " is-active" : ""}`}
              >
                {overviewLabel}
              </Link>
              <Link
                href={subBarConfig.docsHref}
                className={`eco-subbar-link${subBarConfig.docsActive ? " is-active" : ""}`}
              >
                {docsLabel}
              </Link>
              {subBarConfig.extra.external ? (
                <a
                  href={subBarConfig.extra.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="eco-subbar-link eco-subbar-extra"
                >
                  <span>{subBarConfig.extra.label}</span>
                  <IconArrowUpRight size={13} />
                </a>
              ) : subBarConfig.extra.href.endsWith(".txt") ? (
                <a
                  href={subBarConfig.extra.href}
                  className="eco-subbar-link eco-subbar-extra"
                >
                  {subBarConfig.extra.label}
                </a>
              ) : (
                <Link
                  href={subBarConfig.extra.href}
                  className={`eco-subbar-link eco-subbar-extra${"active" in subBarConfig.extra && subBarConfig.extra.active ? " is-active" : ""}`}
                >
                  {subBarConfig.extra.label}
                </Link>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
};

export default EcosystemHeader;
