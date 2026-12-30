import {
  Badge,
  Button,
  cn,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useDialog,
} from "@alepha/ui";
import { PinnedPromptsButton, formatReference } from "@lore/core/web";
import { useAction, useClient, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import {
  CalendarCheck,
  CircleDashed,
  Inbox,
  Link2,
  Pencil,
  Play,
  Send,
  Target,
} from "lucide-react";

import type { ReleaseController } from "../../../../../api/controllers/ReleaseController.ts";
import type { ReleaseResource } from "../../../../../api/schemas/releaseResourceSchema.ts";
import { currentReleasesAtom } from "../../../atoms/currentReleasesAtom.ts";
import { releasePromptItem } from "../prompts/releasePromptItem.ts";
import { releaseBuckets } from "./releaseBuckets.ts";
import ReleaseDefaultBadge from "./ReleaseDefaultBadge.tsx";
import ReleaseProgressBar from "./ReleaseProgressBar.tsx";
import {
  releaseState,
  STATE_ICONS,
  STATE_LABEL_KEYS,
  STATE_TONE,
} from "./releaseState.ts";
import { useReleaseDraft } from "./useReleaseDraft.ts";
import { useSetDefaultRelease } from "./useSetDefaultRelease.ts";

export interface ReleaseTabsActionsProps {
  release: ReleaseResource;
  onEdit: () => void;
  onChanged: () => void;
}

/**
 * The end of a release page's tab bar: its state, its date, how far along it
 * is, and what you can do to it.
 *
 * It was a band of its own above the tabs, and that band repeated the tag the
 * breadcrumb already says (#Q6660). The counts of epics and of artifacts that
 * stood there are on the tabs' own badges, and the quests are the ratio here.
 *
 * **There is no deployment fact here.** An earlier draft had a Deployments
 * tab and a "furthest environment" entry; both were cut, and putting the
 * environment back in this line would be the tab returning through the side
 * door.
 */
const ReleaseTabsActions = (props: ReleaseTabsActionsProps) => {
  const { release } = props;
  const { tr, l } = useI18n();
  const dialog = useDialog();
  const releaseApi = useClient<ReleaseController>();
  const defaultRelease = useSetDefaultRelease();
  const releaseDraft = useReleaseDraft();
  const [releases] = useStore(currentReleasesAtom);
  // The release this one depends on (#Q6321): until it is published, no
  // quest of this one can be accepted.
  const predecessor =
    release.dependsOn != null
      ? releases?.find((it) => it.id === release.dependsOn)
      : undefined;

  const published = !!release.releasedAt;
  const state = releaseState(release);
  const StateIcon = STATE_ICONS[state];
  const buckets = releaseBuckets(release.progress);

  // One `useAction` per verb, each holding its confirmation (#E59, #Q2326):
  // backing out sends nothing, and a refusal is the server's sentence, toasted
  // by the root `ActionErrorToaster`.
  const publishAction = useAction<[], void>(
    {
      handler: async () => {
        const ok = await dialog.confirm({
          title: tr("release.publish.title"),
          description: tr("release.publish.description", {
            args: [release.tag ?? String(release.number)],
          }),
          confirmLabel: tr("release.publish.confirm"),
          cancelLabel: tr("common.cancel"),
          destructive: true,
        });
        if (!ok) return;
        await releaseApi.publishRelease({
          params: { id: release.id },
          body: {},
        });
        props.onChanged();
      },
      // The quests that waited for this release no longer do (#Q6321).
      invalidates: [["quest", release.projectId]],
    },
    [
      releaseApi,
      dialog,
      release.id,
      release.tag,
      release.number,
      props.onChanged,
      tr,
    ],
  );

  // Page-wide across the bar's writes.
  const submitting =
    publishAction.loading || defaultRelease.busy || releaseDraft.busy;

  const DateIcon = published ? CalendarCheck : Target;

  return (
    <>
      <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        {/* The SAME chip the Releases table draws, from the same three
            tables in `releaseState.ts`: a second vocabulary for a state the
            list already names would let the two surfaces disagree. */}
        <span className="flex items-center gap-1.5">
          <Badge variant="tint" tone={STATE_TONE[state]}>
            <StateIcon className="size-3" />
            {tr(STATE_LABEL_KEYS[state])}
          </Badge>
          <ReleaseDefaultBadge release={release} />
        </span>
        {/* Left out where the row would wrap for it, between a phone (which
            wraps anyway) and a wide screen: the Target or Shipped card on
            Overview says it. */}
        <span className="flex items-center gap-1.5 @3xl/plate:hidden @7xl/plate:flex">
          <DateIcon className="size-[13px] shrink-0" aria-hidden />
          {/* Just the date. The caveat that a target is only an estimate is
              said once on this page, in the Target card on Overview. */}
          {published
            ? tr("release.meta.released", {
                args: [l(release.releasedAt as string, { date: "ll" })],
              })
            : release.targetDate
              ? tr("release.meta.target", {
                  args: [l(release.targetDate, { date: "ll" })],
                })
              : tr("release.list.noTarget")}
        </span>
        {predecessor && (
          <span className="flex items-center gap-1.5">
            <Link2 className="size-[13px] shrink-0" aria-hidden />
            {tr(
              predecessor.releasedAt || published
                ? "release.meta.after"
                : "release.meta.waitsFor",
              {
                args: [
                  predecessor.tag ??
                    formatReference("release", predecessor.number),
                ],
              },
            )}
          </span>
        )}
        {/* A published release's counts are the record of what shipped, not a
            live measure, and the title is where that is said. */}
        <span
          className="flex items-center gap-2"
          title={String(
            published
              ? tr("release.plate.frozen")
              : tr("release.hero.progress"),
          )}
        >
          <span className="text-foreground font-mono font-semibold">
            {buckets.completed}/{buckets.total}
          </span>
          <span
            className={cn(
              "w-24",
              // An open release's buttons need the room on a laptop.
              !published && "@3xl/plate:hidden @7xl/plate:block",
            )}
          >
            <ReleaseProgressBar buckets={buckets} />
          </span>
        </span>
      </div>

      {/* Wraps: on a phone, three buttons in a longer language outgrow the
          row (#Q4576). */}
      <div className="flex flex-wrap items-center gap-1">
        {/* The prompts pinned on the Release view (#Q6101), the release
            filled in. */}
        <PinnedPromptsButton
          page="release"
          item={releasePromptItem(release, tr)}
          size="icon-sm"
        />
        {/* Hidden rather than disabled once published. A published release
            is a record: the server refuses every write to it, and an
            affordance that always fails is worse than no affordance. */}
        {/* Never offered on a published release: the server refuses it, and
            the affordance would always fail. Hidden rather than disabled
            without `release:manage`, the same rule as Publish below. */}
        {!published && defaultRelease.can && (
          <Button
            variant="minimal"
            size="sm"
            disabled={submitting}
            loading={defaultRelease.busy}
            // The words go where the bar is short of room, so the title says it.
            title={String(
              release.defaultSince
                ? tr("release.default.clear")
                : tr("release.default.set"),
            )}
            onClick={() =>
              void (release.defaultSince
                ? defaultRelease.clear(release)
                : defaultRelease.set(release))
            }
          >
            <Inbox className="size-3.5" />
            <span className="@3xl/plate:sr-only @7xl/plate:not-sr-only">
              {release.defaultSince
                ? tr("release.default.clear")
                : tr("release.default.set")}
            </span>
          </Button>
        )}
        {/* Back to draft (#Q6382). Never on
            the default release, which is open by definition; the server says
            what is in the way when the release holds more than drafts. */}
        {state === "open" && !release.defaultSince && releaseDraft.can && (
          // Icon only, like the pencil: a rare act, and its words would push
          // every open release's buttons onto a second row.
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="minimal"
                  size="icon-sm"
                  aria-label={tr("release.draft.back")}
                  disabled={submitting}
                  loading={releaseDraft.busy}
                  onClick={() =>
                    void releaseDraft
                      .set(release, true)
                      .then((done) => done && props.onChanged())
                  }
                />
              }
            >
              <CircleDashed className="size-3.5" />
            </TooltipTrigger>
            <TooltipContent>{tr("release.draft.back")}</TooltipContent>
          </Tooltip>
        )}
        {!published && releaseApi.updateRelease.can() && (
          // Icon only and minimal, like the epic header's (#Q4509, #Q5840):
          // the pencil says what it does, the tooltip and the label name it.
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="minimal"
                  size="icon-sm"
                  aria-label={tr("release.detail.edit")}
                  data-testid="release-edit"
                  onClick={props.onEdit}
                />
              }
            >
              <Pencil className="size-3.5" />
            </TooltipTrigger>
            <TooltipContent>{tr("release.detail.edit")}</TooltipContent>
          </Tooltip>
        )}
        {/* ⚠️ Hidden, not disabled, when the rank lacks `release:manage`: a
            release nobody here may publish should not advertise a Publish
            button. The rule for the whole epic is hide by default and disable
            only where absence would make the layout lie - this row has other
            content, so it does not. */}
        {/* Publishing is final (#Q3836): a published release offers no
            way back, so the button goes with the publication. */}
        {/* A draft release opens before anything else (#Q6382): the server
            refuses to publish one, so Open takes Publish's place. */}
        {state === "draft" && releaseDraft.can && (
          <Button
            size="sm"
            disabled={submitting}
            loading={releaseDraft.busy}
            onClick={() =>
              void releaseDraft
                .set(release, false)
                .then((done) => done && props.onChanged())
            }
          >
            <Play className="size-3.5" />
            {tr("release.draft.open")}
          </Button>
        )}
        {!releaseApi.publishRelease.can() || state !== "open" ? null : (
          <Button
            size="sm"
            disabled={submitting}
            loading={publishAction.loading}
            onClick={() => void publishAction.run()}
          >
            <Send className="size-3.5" />
            {tr("release.publish.action")}
          </Button>
        )}
      </div>
    </>
  );
};

export default ReleaseTabsActions;
