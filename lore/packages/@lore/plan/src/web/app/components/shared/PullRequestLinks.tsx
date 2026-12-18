import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  cn,
  textLinkUnderlineClassName,
} from "@alepha/ui";
import type { PullRequestController } from "@lore/core/api";
import { currentProjectAtom } from "@lore/core/web";
import { useClient, useQuery, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { useState } from "react";

import type { PullRequest } from "../../../../api/schemas/pullRequestSchema.ts";
import PullRequestStateChip from "./PullRequestStateChip.tsx";
import RailOverflow from "./RailOverflow.tsx";

export interface PullRequestLinksProps {
  pullRequests: Array<
    Pick<PullRequest, "url" | "number" | "title"> & { at?: string }
  >;
  /**
   * `end` in the quest rail, whose values are right-aligned; `start` on the
   * epic page's aside, whose are not.
   */
  align?: "start" | "end";
  /**
   * One line when there is more than one (#Q4632): the most relevant pull
   * request with its state, `+N`, and a hover card listing them all. The
   * quest rail sets it, and the epic page's aside too (#Q5190), so the two
   * read the same; the card opens on the side `align` names.
   */
  collapse?: boolean;
}

/**
 * A quest's or an epic's pull requests, each linked by the URL it was
 * recorded with (#Q3707): the quest rail and the epic page draw the same
 * list from the same component, so the two cannot drift on the label or on
 * what an unlinkable entry looks like.
 *
 * `#118` when the number was recorded, the URL without its scheme when it
 * was not. The title is a tooltip, as a commit's message is on the rail: the
 * column is narrow and the number is the identifier.
 *
 * The URL was checked to be http or https when it was written; it is checked
 * again here, so a row that somehow is not renders as text rather than an
 * `href` nothing vetted.
 *
 * For a project connected to GitHub, each one shows its state and checks
 * (#Q4367), read from Lore's own rows and refreshed every 30 s while one
 * shown is open (the poll stops itself, and pauses on a hidden tab).
 *
 * With `collapse` and more than one, the line shows an open or draft one
 * first, otherwise the latest recorded, and the card lists every one with its
 * state and title.
 */
const PullRequestLinks = (props: PullRequestLinksProps) => {
  const { tr } = useI18n();
  const [project] = useStore(currentProjectAtom);
  const api = useClient<PullRequestController>();
  const urls = props.pullRequests.map((pr) => pr.url);
  const [live, setLive] = useState(false);
  const states = useQuery(
    {
      key: ["pull-request-states", project?.id, urls.join(" ")],
      handler: async () => {
        const answer = await api.getPullRequestStates({
          params: { projectId: project!.id },
          body: { urls: urls.slice(0, 50) },
        });
        setLive(
          answer.items.some(
            (state) => state.state === "open" || state.state === "draft",
          ),
        );
        return answer;
      },
      enabled: project !== undefined && urls.length > 0,
      // Set only while a shown pull request can still move.
      runEvery: live ? 30_000 : undefined,
      onError: () => {},
    },
    // `runEvery` is read on each render, so `live` stays out of the deps.
    [api, project?.id, urls.join(" ")],
  );
  const byUrl = new Map(
    (states.data?.items ?? []).map((state) => [state.url, state]),
  );
  type Item = PullRequestLinksProps["pullRequests"][number];

  const lorePullRequestPathOf = (url: string): `/${string}` | undefined => {
    const match =
      /^(?:https?:\/\/[^/]+)?(\/([^/]+)\/code\/[^/]+\/pulls\/\d+)(?:[/?#]|$)/.exec(
        url,
      );
    if (!match) return undefined;
    const [, path, slug] = match;
    if (
      project?.repositoryProvider === "lore" ||
      (project?.slug && slug === project.slug)
    ) {
      return path as `/${string}`;
    }
    return undefined;
  };

  /** The number, or the URL without its scheme; linked when it is http(s). */
  const linkedOf = (pr: Item) => {
    const label = pr.number
      ? `#${pr.number}`
      : pr.url.replace(/^https?:\/\//i, "");
    const lorePath = lorePullRequestPathOf(pr.url);
    const link = lorePath ? (
      <Link
        href={lorePath}
        className={cn(
          textLinkUnderlineClassName,
          "hover:text-foreground max-w-full truncate",
        )}
        onClick={(event) => event.stopPropagation()}
      >
        {label}
      </Link>
    ) : /^https?:\/\//i.test(pr.url) ? (
      <a
        href={pr.url}
        target="_blank"
        rel="noopener noreferrer"
        className={cn(
          textLinkUnderlineClassName,
          "hover:text-foreground max-w-full truncate",
        )}
        onClick={(event) => event.stopPropagation()}
      >
        {label}
      </a>
    ) : (
      <span className="max-w-full truncate">{label}</span>
    );

    const state = byUrl.get(pr.url);
    return state ? (
      <span className="inline-flex min-w-0 items-center gap-1">
        {link}
        <PullRequestStateChip state={state} />
      </span>
    ) : (
      link
    );
  };

  if (props.collapse && props.pullRequests.length > 1) {
    const all = props.pullRequests;
    // The latest of a list, by `at`; recorded in order, so the last wins a
    // tie or a missing `at`.
    const latestOf = (items: Item[]) =>
      items.reduce((best, pr) =>
        pr.at && best.at && pr.at < best.at ? best : pr,
      );
    const moving = all.filter((pr) => {
      const state = byUrl.get(pr.url)?.state;
      return state === "open" || state === "draft";
    });
    // States arrive after the first render, so the line may move from the
    // latest to an open one once they do.
    const summary = latestOf(moving.length ? moving : all);
    return (
      <RailOverflow
        summary={<span className="min-w-0">{linkedOf(summary)}</span>}
        count={all.length}
        label={tr("quest.rail.pullRequests.more", { args: [all.length] })}
        testId="pull-requests"
        align={props.align === "start" ? "start" : "end"}
      >
        {all.map((pr) => (
          <div
            key={pr.url}
            className="flex min-w-0 flex-col gap-0.5"
            data-testid="pull-requests-card-item"
          >
            <span className="flex min-w-0">{linkedOf(pr)}</span>
            {pr.title && (
              <span className="text-muted-foreground line-clamp-2 text-xs">
                {pr.title}
              </span>
            )}
          </div>
        ))}
      </RailOverflow>
    );
  }

  return (
    <span
      className={`flex min-w-0 flex-wrap gap-x-2 gap-y-0.5 ${props.align === "start" ? "justify-start" : "justify-end"}`}
    >
      {props.pullRequests.map((pr) => {
        const linked = linkedOf(pr);

        if (!pr.title) {
          return (
            <span key={pr.url} className="min-w-0">
              {linked}
            </span>
          );
        }

        return (
          <Tooltip key={pr.url}>
            <TooltipTrigger
              render={<span className="min-w-0">{linked}</span>}
            />
            <TooltipContent className="max-w-xs text-left">
              {pr.title}
            </TooltipContent>
          </Tooltip>
        );
      })}
    </span>
  );
};

export default PullRequestLinks;
