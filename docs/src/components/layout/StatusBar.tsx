import { ClientOnly, useAlepha } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouterState } from "alepha/react/router";
import { useEffect, useState } from "react";

const StatusBar = () => {
  const alepha = useAlepha();
  const state = useRouterState();
  const { l } = useI18n();
  const currentPage = state.url?.pathname || "/";

  return (
    <div
      className="hidden-mobile flex items-center px-4"
      style={{
        height: 24,
        background: "var(--color-bg)",
        borderTop: "1px solid var(--color-border)",
        fontSize: 12,
        color: "var(--color-text-muted)",
        fontFamily: "monospace",
      }}
    >
      {/* Left side */}
      <div className="flex items-center gap-4">
        <div className="flex items-center gap-1">
          <span
            style={{
              width: 8,
              height: 8,
              borderRadius: "50%",
              background: "#22c55e",
              animation: "pulse 2s ease-in-out infinite",
              display: "inline-block",
            }}
          />
          <span>ready</span>
        </div>

        <span style={{ color: "var(--color-border)" }}>│</span>

        <span>main</span>

        <span style={{ color: "var(--color-border)" }}>│</span>

        <span>{currentPage.startsWith("/bay/docs") ? "Go" : "TypeScript"}</span>

        {/* Client-only text sits at the END of the left group, where growing
            after hydration moves nothing: in the right-aligned group it pushed
            every item before it to the left, a layout shift on each load. */}
        <ClientOnly>
          <span style={{ color: "var(--color-border)" }}>│</span>
          <span>
            built{" "}
            {l(alepha.meta.build.date?.split("T")[0] || "", {
              date: "fromNow",
            })}
          </span>
        </ClientOnly>
      </div>

      {/* Right side */}
      <div className="ml-auto flex items-center gap-4">
        <span>UTF-8</span>

        <span style={{ color: "var(--color-border)" }}>│</span>

        <span style={{ color: "var(--color-cyan)" }}>
          {currentPage === "/"
            ? "home"
            : currentPage
                .replace(/^\/(framework|lore|bay)?\/?docs\//, "")
                .replace(/-/g, "_")}
          .md
        </span>

        <span
          className="hidden-mobile"
          style={{ color: "var(--color-border)" }}
        >
          │
        </span>

        {/* Room for `00:00:00` before the clock mounts, so the right-aligned
            group does not move when it does. */}
        <span
          className="hidden-mobile"
          style={{ display: "inline-block", minWidth: "8ch" }}
        >
          <LiveClock />
        </span>
      </div>
    </div>
  );
};

export default StatusBar;

// =============================================================================
// LIVE CLOCK
// =============================================================================

const LiveClock = () => {
  const [time, setTime] = useState(() => new Date());

  useEffect(() => {
    const interval = setInterval(() => setTime(new Date()), 1000);
    return () => clearInterval(interval);
  }, []);

  return (
    <ClientOnly>
      <span>{time.toLocaleTimeString("en-US", { hour12: false })}</span>
    </ClientOnly>
  );
};
