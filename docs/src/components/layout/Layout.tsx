import {
  Kbd,
  PaneResizer,
  Sheet,
  SheetContent,
  SheetTitle,
  Toaster,
  TooltipProvider,
} from "@alepha/ui";
import { NavigationProgress } from "@alepha/ui/shell";
import { useEvents } from "alepha/react";
import { NestedView, useRouterState } from "alepha/react/router";
import { useCallback, useEffect, useRef, useState } from "react";

import CommandPalette from "./CommandPalette.tsx";
import EcosystemHeader from "./EcosystemHeader.tsx";
import KeyboardShortcutsHelp from "./KeyboardShortcutsHelp.tsx";
import Sidebar from "./Sidebar.tsx";
import StatusBar from "./StatusBar.tsx";

import styles from "./Layout.module.css";

// =============================================================================
// SIDEBAR RESIZER
// =============================================================================

const SIDEBAR_MIN = 200;
const SIDEBAR_MAX = 500;
const SIDEBAR_DEFAULT = 280;
const SIDEBAR_WIDTH_KEY = "alepha-docs-sidebar-width";

const getInitialSidebarWidth = (): number => {
  if (typeof window !== "undefined") {
    const stored = localStorage.getItem(SIDEBAR_WIDTH_KEY);
    if (stored) {
      const width = Number.parseInt(stored, 10);
      if (width >= SIDEBAR_MIN && width <= SIDEBAR_MAX) {
        return width;
      }
    }
  }
  return SIDEBAR_DEFAULT;
};

// =============================================================================
// LAYOUT
// =============================================================================

const Layout = () => {
  return (
    <TooltipProvider>
      <NavigationProgress />
      <LayoutContent />
      <Toaster />
    </TooltipProvider>
  );
};

export default Layout;

// =============================================================================
// LAYOUT CONTENT
// =============================================================================

const LayoutContent = () => {
  const state = useRouterState();
  // A layer whose loader failed renders NotFound through the route's
  // errorHandler and is not that route's page: it takes the plain layout the
  // `/404` route has, which is also the shell the edge serves for EVERY
  // unknown path (`not_found_handling: "404-page"`). Wrapping it in the IDE
  // layout instead, tabs, explorer and status bar around a 404, is what
  // broke hydration on every missing docs URL in production (error #521,
  // quest #1675): the prerendered shell had none of it.
  const layer = state.layers.slice(-1)[0];
  const hasSidebar = layer?.route?.sidebar === true && !layer?.error;
  const [focusMode, setFocusMode] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(SIDEBAR_DEFAULT);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const lastKeyRef = useRef<string>("");
  const lastKeyTimeRef = useRef<number>(0);

  // Load sidebar width from localStorage on mount
  useEffect(() => {
    // localStorage is client-only, so the width has to be seeded after mount or
    // the server and the hydration render disagree.
    // oxlint-disable-next-line react/set-state-in-effect
    setSidebarWidth(getInitialSidebarWidth());
  }, []);

  // Listen for keyboard help event from header button
  useEffect(() => {
    const handleShowHelp = () => setShowHelp(true);
    window.addEventListener("show-keyboard-help", handleShowHelp);
    return () =>
      window.removeEventListener("show-keyboard-help", handleShowHelp);
  }, []);

  // Listen for mobile sidebar toggle and close events
  useEffect(() => {
    const handleToggle = () => setMobileSidebarOpen((prev) => !prev);
    const handleClose = () => setMobileSidebarOpen(false);
    window.addEventListener("toggle-mobile-sidebar", handleToggle);
    window.addEventListener("close-mobile-sidebar", handleClose);
    return () => {
      window.removeEventListener("toggle-mobile-sidebar", handleToggle);
      window.removeEventListener("close-mobile-sidebar", handleClose);
    };
  }, []);

  const handleSidebarResize = useCallback((width: number) => {
    setSidebarWidth(width);
  }, []);

  const handleSidebarResizeEnd = useCallback((width: number) => {
    setSidebarWidth(width);
    localStorage.setItem(SIDEBAR_WIDTH_KEY, String(width));
  }, []);

  // Scroll restoration and close mobile sidebar on navigation
  useEvents(
    {
      "react:transition:end": () => {
        contentRef.current?.scrollTo(0, 0);
        setMobileSidebarOpen(false);
      },
    },
    [],
  );

  // Keyboard shortcuts
  useEffect(() => {
    if (!hasSidebar) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      // Ignore if typing in an input
      const target = e.target as HTMLElement;
      if (
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.isContentEditable
      ) {
        return;
      }

      const container = contentRef.current;
      // The event's own clock, not `Date.now()`. This measures the gap between
      // two keystrokes for the `gg` chord, and `timeStamp` is the reading that
      // actually belongs to the input: it is monotonic from the page's time
      // origin, so a system clock adjustment between the two `g`s cannot widen
      // or collapse the window. It also keeps the handler off the wall clock,
      // which the repository reserves for `DateTimeProvider` - and there is
      // nothing here for `travel()` to mean.
      const now = e.timeStamp;

      // Handle key sequences (like gg)
      if (
        e.key === "g" &&
        lastKeyRef.current === "g" &&
        now - lastKeyTimeRef.current < 500
      ) {
        // gg - go to top
        container?.scrollTo({ top: 0, behavior: "smooth" });
        lastKeyRef.current = "";
        return;
      }

      lastKeyRef.current = e.key;
      lastKeyTimeRef.current = now;

      switch (e.key) {
        case "j":
          // Scroll down
          container?.scrollBy({ top: 100, behavior: "smooth" });
          break;
        case "k":
          // Scroll up
          container?.scrollBy({ top: -100, behavior: "smooth" });
          break;
        case "G":
          // Go to bottom
          container?.scrollTo({
            top: container.scrollHeight,
            behavior: "smooth",
          });
          break;
        case "f":
          // Toggle focus mode
          setFocusMode((prev) => !prev);
          break;
        case "/":
          // Open search (dispatch Cmd+K)
          e.preventDefault();
          window.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "k",
              metaKey: navigator.platform.toLowerCase().includes("mac"),
              ctrlKey: !navigator.platform.toLowerCase().includes("mac"),
            }),
          );
          break;
        case "?":
          // Show help
          setShowHelp(true);
          break;
        case "Escape":
          setShowHelp(false);
          setFocusMode(false);
          break;
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [hasSidebar]);

  // Home page layout - header without tabs, no sidebar
  if (!hasSidebar) {
    return (
      <div className="flex min-h-screen w-full flex-col">
        {/* Keyboard Shortcuts Help */}
        <KeyboardShortcutsHelp
          open={showHelp}
          onClose={() => setShowHelp(false)}
        />

        {/* Calm ecosystem header on product, blog, and changelog views */}
        <div className={styles.stickyHeader}>
          <EcosystemHeader />
        </div>

        {/* Content */}
        <main id="main-content" className="flex-1" role="main">
          <NestedView />
        </main>

        {/* Command Palette available everywhere */}
        <CommandPalette />
      </div>
    );
  }

  // Docs page layout - full IDE with sidebar
  const docsPath = state.url?.pathname ?? "";
  // Lore's and Bay's docs take their product's colour as the brand, and so as
  // the UI's primary (`variables.css`).
  const docsAccent = docsPath.startsWith("/lore/docs")
    ? " docs-accent-lore"
    : docsPath.startsWith("/bay/docs")
      ? " docs-accent-bay"
      : "";

  return (
    <div
      className={`terminal-page${docsAccent}`}
      style={{ minHeight: "100vh", width: "100%" }}
    >
      {/* Keyboard Shortcuts Help */}
      <KeyboardShortcutsHelp
        open={showHelp}
        onClose={() => setShowHelp(false)}
      />

      {/* Focus Mode Notification */}
      {focusMode && (
        <div
          className={`${styles.notification} ${styles.focusNotification}`}
          role="status"
          aria-live="polite"
        >
          Focus mode • Press <Kbd>f</Kbd> or <Kbd>Esc</Kbd> to exit
        </div>
      )}

      {/* Mobile Sidebar Drawer */}
      <Sheet open={mobileSidebarOpen} onOpenChange={setMobileSidebarOpen}>
        <SheetContent
          side="start"
          showCloseButton={false}
          className="w-[300px] gap-0 p-0"
        >
          <SheetTitle className="sr-only">Documentation explorer</SheetTitle>
          <Sidebar isMobileDrawer />
        </SheetContent>
      </Sheet>

      {/* Main Docs Layout inside the unified site shell */}
      <div className="flex h-screen w-full flex-col">
        {/* Same top navigation bar as the rest of alepha.dev */}
        {!focusMode && <EcosystemHeader />}

        {/* Main Content Area */}
        <div className={`flex w-full flex-1 ${styles.mainContainer}`}>
          {/* Sidebar - File Tree */}
          {!focusMode && (
            <Sidebar
              width={sidebarWidth}
              resizer={
                <PaneResizer
                  label="Resize sidebar"
                  width={sidebarWidth}
                  minWidth={SIDEBAR_MIN}
                  maxWidth={SIDEBAR_MAX}
                  defaultWidth={SIDEBAR_DEFAULT}
                  onResize={handleSidebarResize}
                  onWidth={handleSidebarResizeEnd}
                />
              }
            />
          )}

          {/* Content */}
          <main
            ref={contentRef}
            id="main-content"
            className={`flex-1 ${styles.contentArea}`}
            role="main"
          >
            <NestedView />
          </main>
        </div>

        {/* Status Bar */}
        {!focusMode && <StatusBar />}
      </div>

      {/* Command Palette */}
      <CommandPalette />
    </div>
  );
};
