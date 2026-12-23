import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { useEffect, useRef } from "react";

export interface AnalyticsTab {
  id: string;
  label: string;
  href: string;
}

export interface AnalyticsTabsProps {
  tabs: AnalyticsTab[];
  value: string;
}

/**
 * The pages of the analytics section, as links: a middle click opens one in
 * its own tab. They scroll sideways where they do not fit.
 */
export const AnalyticsTabs = (props: AnalyticsTabsProps) => {
  const { tr } = useI18n();
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    nav.current
      ?.querySelector("[aria-current=page]")
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [props.value]);

  return (
    <nav
      ref={nav}
      aria-label={tr("admin.analytics.pages", { default: "Analytics pages" })}
      className="flex h-11 min-w-0 flex-[1_0_100%] [scrollbar-width:none] items-stretch gap-0.5 overflow-x-auto xl:h-full xl:flex-1"
    >
      {props.tabs.map((tab) => {
        const current = tab.id === props.value;
        return (
          <Link
            key={tab.id}
            href={tab.href}
            aria-current={current ? "page" : undefined}
            className="text-muted-foreground hover:text-foreground aria-[current=page]:text-foreground aria-[current=page]:after:bg-primary focus-visible:ring-ring/60 relative flex items-center rounded-sm px-2.5 text-[13px] font-medium whitespace-nowrap outline-none ring-inset after:absolute after:inset-x-2.5 after:bottom-0 after:h-0.5 after:rounded-t-full focus-visible:ring-2"
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
};
