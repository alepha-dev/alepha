import {
  Button,
  Empty,
  EmptyDescription,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@alepha/ui";
import { IconArrowLeft, IconSearch } from "@tabler/icons-react";
import { Link, useQueryParams } from "alepha/react/router";
import { useCallback, useMemo, useState, useSyncExternalStore } from "react";

import { changelogScopeQuerySchema } from "../config/changelogScopeQuerySchema.ts";
import {
  matchesChangelogScope,
  parseChangelogScope,
} from "../config/changelogScopes.ts";
import type { ChangelogEntry } from "../config/docs.ts";
import ChangelogIndex from "./ChangelogIndex.tsx";
import ChangelogRelease from "./ChangelogRelease.tsx";
import ChangelogScopeFilter from "./ChangelogScopeFilter.tsx";
import EcosystemFooter from "./layout/EcosystemFooter.tsx";

import styles from "./Changelog.module.css";

export interface ChangelogProps {
  entries: ChangelogEntry[];
}

/**
 * How many releases the page carries. Roughly a year of them.
 *
 * The limit is the whole reason the releases can be open again. The full
 * history is 97 releases and grows every fortnight, and rendering all of it
 * was what made collapsing them look necessary. A fixed window does not grow.
 *
 * It is not small: ten releases is 1109 changes and 886 KB of prerendered
 * HTML, 49 KB of it over the wire once brotli has had it, which is what the
 * edge actually serves. Adding an eleventh is a decision to be taken with that
 * measured again, not assumed.
 */
const RELEASE_LIMIT = 10;

/**
 * Every release, older ones included. Each GitHub Release carries the same
 * notes as its Lore release (#Q3640), so it is where the history continues
 * past the page's window.
 */
const CHANGELOG_URL = "https://github.com/alepha-dev/alepha/releases";

/**
 * The recent release history on one route: the latest release open, the
 * others shut to their header and change count, and an index above them that
 * jumps to any one and opens it (#Q4011).
 *
 * `?scope=` narrows it: a group id from the buttons (`framework`, `cli`, `ui`,
 * `lore`, `bay`) or a raw comma-separated list of scope tokens. A release with
 * nothing left after filtering drops off the timeline rather than showing an
 * empty card, and the ones left are shut, the latest too, until one is opened.
 */
const INITIAL_PAGE_SIZE = 5;

const Changelog = (props: ChangelogProps) => {
  const [params, setParams] = useQueryParams(changelogScopeQuerySchema, {
    format: "querystring",
  });
  const [expandedItems, setExpandedItems] = useState<Set<string>>(new Set());
  const [toggled, setToggled] = useState<Map<string, boolean>>(() => new Map());
  const [query, setQuery] = useState("");
  const [visibleCount, setVisibleCount] = useState(INITIAL_PAGE_SIZE);

  /**
   * ⚠️ The filter is applied only after hydration, and this is why.
   *
   * Every route here is prerendered (`static: true`), and a static host serves
   * one file per path: `/changelog?scope=ui` is answered with the HTML built
   * for `/changelog`, which is unfiltered. Reading the param during the first
   * client render would then disagree with that HTML and hydration would fail
   * (React #418), which the `hydration` e2e suite treats as a failure. So the
   * first render reproduces the prerender, and the filter arrives one render
   * later - visible only on a deep link that already carries a scope.
   *
   * `useSyncExternalStore` rather than a `useState` + `useEffect` mount flag,
   * the same way `ClientOnly` does it: it reports `false` for both the server
   * render and the hydration pass, then `true`.
   */
  const hydrated = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const scope = hydrated ? params.scope : undefined;

  const toggleItem = useCallback((key: string) => {
    setExpandedItems((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }, []);

  const onSelect = useCallback(
    (next: string | undefined) => {
      setToggled(new Map());
      // A new scope starts on its first page, as on a first visit (#Q4618).
      setVisibleCount(INITIAL_PAGE_SIZE);
      setParams({ scope: next });
    },
    [setParams],
  );

  const releases = useMemo(() => {
    const recent = props.entries.slice(0, RELEASE_LIMIT);
    const tokens = parseChangelogScope(scope);
    const q = query.trim().toLowerCase();
    if (tokens.length === 0 && !q) return recent;

    // A group with nothing left drops off its release, and a release with no
    // group left drops off the timeline.
    return recent
      .map((entry) => ({
        ...entry,
        groups: entry.groups
          .map((group) => ({
            ...group,
            changes: group.changes.filter((change) => {
              if (
                tokens.length > 0 &&
                !matchesChangelogScope(change.scope, tokens)
              ) {
                return false;
              }
              if (!q) return true;
              const haystack =
                `${change.scope} ${change.message} ${group.name} ${entry.version}`.toLowerCase();
              return haystack.includes(q);
            }),
          }))
          .filter((group) => group.changes.length > 0),
      }))
      .filter((entry) => entry.groups.length > 0);
  }, [props.entries, scope, query]);

  // The pagination holds under a scope and a search too: a filter can leave
  // every release in the window, and each one mounted at once is what the
  // collapsing was for (#Q4618).
  const displayedReleases = releases.slice(0, visibleCount);
  const hasMoreReleases = displayedReleases.length < releases.length;

  const latest = props.entries[0]?.version;

  /**
   * Which releases show their changes, unless the reader toggled one.
   *
   * With no filter, the latest. Under a scope, none (#Q4618): a scope keeps
   * most changes of most releases, so opening them all mounted hundreds of
   * rows in one render and the page lagged on the first scroll. The headers
   * carry the filtered change count, and the index or a click opens one.
   * A search opens what it matched: it is typed to find a change, and what
   * it leaves is usually a handful of rows.
   */
  const isOpen = (version: string) =>
    toggled.get(version) ??
    (query.trim() ? true : scope ? false : version === latest);

  const onOpenChange = useCallback((version: string, open: boolean) => {
    setToggled((prev) => {
      if (prev.get(version) === open) return prev;
      return new Map(prev).set(version, open);
    });
  }, []);

  return (
    <div className="terminal-page">
      <div className={styles.container}>
        {/* Header */}
        <header className={styles.header}>
          <Link href="/" className={styles.back} aria-label={"Back to Home"}>
            <IconArrowLeft size={16} aria-hidden="true" />
            <span>{"Back to Home"}</span>
          </Link>
          <h1 className={styles.title}>
            {"Changelog"}
            <small aria-hidden="true">.md</small>
          </h1>
          <InputGroup className="eco-changelog-search">
            <InputGroupAddon>
              <IconSearch aria-hidden="true" />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
              placeholder={"Filter changes (e.g. orm, bay, form)..."}
              aria-label={"Filter changelog entries"}
            />
          </InputGroup>
          <ChangelogScopeFilter scope={scope} onSelect={onSelect} />
          <ChangelogIndex
            entries={releases}
            onJump={(version) => {
              setVisibleCount(RELEASE_LIMIT);
              onOpenChange(version, true);
            }}
          />
        </header>

        {/* Timeline */}
        <div
          className={styles.timeline}
          role="feed"
          aria-label="Changelog entries"
        >
          {displayedReleases.map((entry) => (
            <ChangelogRelease
              key={entry.version}
              entry={entry}
              isLatest={entry.version === latest}
              open={isOpen(entry.version)}
              onOpenChange={onOpenChange}
              expandedItems={expandedItems}
              onToggleItem={toggleItem}
            />
          ))}

          {hasMoreReleases ? (
            <div className="eco-changelog-more">
              <Button
                variant="outlined"
                onClick={() => setVisibleCount((n) => n + INITIAL_PAGE_SIZE)}
              >
                {`Show ${releases.length - displayedReleases.length} older releases`}
              </Button>
            </div>
          ) : null}

          {releases.length === 0 && (
            <Empty>
              <EmptyDescription>
                {`No change in the last ${RELEASE_LIMIT} releases matches `}
                {scope ? <code>{scope}</code> : null}
                {query.trim() ? <code>{query.trim()}</code> : null}
              </EmptyDescription>
            </Empty>
          )}

          {/* Timeline end */}
          <div className={styles.end}>
            <div className={styles.endDot} aria-hidden="true" />
            <a
              className={styles.endLink}
              href={CHANGELOG_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              {"Older releases on GitHub"}
            </a>
          </div>
        </div>
      </div>

      <EcosystemFooter />
    </div>
  );
};

export default Changelog;
