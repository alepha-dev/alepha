import { Button } from "@alepha/ui";
import { formatReference } from "@lore/core/web";
import {
  liveRefresh,
  useAction,
  useClient,
  useQuery,
  useQueryClient,
} from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { ClipboardCheck } from "lucide-react";
import { useState } from "react";

import type { EpicController } from "../../../../../../api/controllers/EpicController.ts";
import type { EpicReviewController } from "../../../../../../api/controllers/EpicReviewController.ts";
import {
  EpicReviewTrayAnswers,
  type EpicReviewTrayDraft,
} from "./EpicReviewTrayAnswers.ts";
import EpicReviewTrayItem from "./EpicReviewTrayItem.tsx";

export interface EpicReviewTrayProps {
  projectId: number;
  epicNumber: number;
  /**
   * Posts the summary of what was recorded in the conversation.
   */
  send?: (text: string) => void;
}

/**
 * An epic's open review blockers and questions, docked above a
 * conversation's composer (#Q5880), from the review items themselves: the
 * bot calls nothing. Submit records every item the member set through the
 * review's own action, as the member, then posts one message saying what
 * was recorded; an item left with nothing set stays open, one answered
 * elsewhere meanwhile is left as it is, and one that failed keeps its draft.
 *
 * It follows the epic: the reviews are read on the Review tab's own key, so
 * an answer given there in this tab shows at once, and read again every few
 * seconds while an item is open, so one answered anywhere else leaves too.
 * Nothing is drawn with no open item, or for a member who cannot answer
 * (`epic:write`, the epic still `draft` or `ready`).
 *
 * Its header stays in view while the questions scroll under it: the card
 * clips (`overflow-clip`) rather than hides, which would make it the
 * header's scroll container (#Q6626).
 */
const EpicReviewTray = (props: EpicReviewTrayProps) => {
  const { tr } = useI18n();
  const epicApi = useClient<EpicController>();
  const reviewApi = useClient<EpicReviewController>();
  const queries = useQueryClient();
  const epicQuery = useQuery(
    {
      key: ["epic-review-tray-epic", props.projectId, props.epicNumber],
      handler: () =>
        epicApi.getEpicByNumber({
          params: { projectId: props.projectId, number: props.epicNumber },
        }),
      // An epic the member cannot read, or a number that names none: no tray.
      onError: () => {},
    },
    [epicApi, props.projectId, props.epicNumber],
  );
  const epic = epicQuery.data;
  const writable =
    Boolean(epic) &&
    (epic!.status === "draft" || epic!.status === "ready") &&
    reviewApi.answerEpicReviewItem.can();

  const [drafts, setDrafts] = useState<Record<number, EpicReviewTrayDraft>>({});
  // The Review tab's key and shape: one cache for both.
  const reviewsKey = ["epic-reviews", props.projectId, { epicId: epic?.id }];
  const [live, setLive] = useState(true);
  // Not while the member sets answers (Lore's poll rule): their draft is
  // what the tray shows, and the read waits for it.
  const editing = Object.keys(drafts).length > 0;
  const reviewsQuery = useQuery(
    {
      key: reviewsKey,
      enabled: writable,
      keepPreviousData: true,
      ...liveRefresh(live && !editing),
      handler: async () => ({
        epicId: epic!.id,
        result: await reviewApi.getEpicReviews({ params: { id: epic!.id } }),
      }),
      onError: () => {},
    },
    [reviewApi, epic?.id, writable, live, editing],
  );
  const reviews =
    reviewsQuery.data?.epicId === epic?.id
      ? reviewsQuery.data?.result
      : undefined;
  const open = EpicReviewTrayAnswers.openItems(
    (reviews?.reviews ?? []).flatMap((review) => review.items),
  );
  // Poll only while something is open: an epic with nothing left to answer
  // has nothing to follow.
  const stillOpen = !reviews || open.length > 0;
  if (stillOpen !== live) setLive(stillOpen);

  const draftOf = (number: number) =>
    drafts[number] ??
    EpicReviewTrayAnswers.initial(open.find((it) => it.number === number)!);
  const joiner = tr("epic.review.tray.with");
  const answered = open.filter((item) =>
    EpicReviewTrayAnswers.answerOf(item, draftOf(item.number), joiner),
  );

  const submit = useAction<[], void>(
    {
      handler: async () => {
        if (!epic) return;
        const lines: string[] = [];
        const recorded: number[] = [];
        const readOpen = async () => {
          const result = await reviewApi.getEpicReviews({
            params: { id: epic.id },
          });
          return {
            result,
            open: new Set(
              EpicReviewTrayAnswers.openItems(
                result.reviews.flatMap((review) => review.items),
              ).map((item) => item.number),
            ),
          };
        };
        try {
          // The poll waits while the member sets answers, and an answer can
          // be given twice: without this read, theirs would replace one
          // somebody gave meanwhile.
          const now = await readOpen();
          for (const item of answered) {
            if (!now.open.has(item.number)) continue;
            const draft = draftOf(item.number);
            const answer = EpicReviewTrayAnswers.answerOf(item, draft, joiner)!;
            await reviewApi.answerEpicReviewItem({
              params: { id: epic.id, number: item.number },
              body: answer,
            });
            recorded.push(item.number);
            lines.push(
              EpicReviewTrayAnswers.line(
                item,
                draft,
                tr("epic.review.tray.waived"),
                joiner,
              )!,
            );
          }
        } finally {
          // What was recorded is recorded, even when a later item was
          // refused: the transcript says so first, then the tray reads the
          // review again.
          if (lines.length > 0 && props.send) {
            props.send(
              [
                tr("epic.review.tray.summary", {
                  args: [formatReference("epic", epic.number)],
                }),
                ...lines,
              ].join("\n"),
            );
          }
          const keep = (kept: (number: number) => boolean) =>
            setDrafts((previous) =>
              Object.fromEntries(
                Object.entries(previous).filter(([number]) =>
                  kept(Number(number)),
                ),
              ),
            );
          keep((number) => !recorded.includes(number));
          const { result, open: left } = await readOpen();
          keep((number) => left.has(number));
          queries.setData(reviewsKey, { epicId: epic.id, result });
        }
      },
    },
    [reviewApi, epic?.id, answered, drafts, props.send],
  );

  if (!epic || !writable || open.length === 0) return null;
  const blockers = open.filter((item) => item.kind === "blocker").length;

  return (
    <section
      data-testid={`epic-review-tray-${props.epicNumber}`}
      aria-label={tr("epic.review.tray.title", {
        args: [formatReference("epic", epic.number)],
      })}
      className="bg-card overflow-clip rounded-lg border shadow-sm"
    >
      <div className="chrome sticky top-0 z-10 flex items-center gap-2 border-b px-3 py-2">
        <ClipboardCheck className="text-muted-foreground size-4 shrink-0" />
        <div className="min-w-0 flex-1 truncate text-sm">
          <span className="font-medium">
            {tr("epic.review.tray.title", {
              args: [formatReference("epic", epic.number)],
            })}
          </span>
          <span className="text-muted-foreground">
            {" · "}
            {blockers > 0
              ? tr("epic.review.openWithBlockers", {
                  args: [String(blockers), String(open.length - blockers)],
                })
              : tr("epic.review.open", { args: [String(open.length)] })}
          </span>
        </div>
        <Button
          size="sm"
          intent="primary"
          data-testid={`epic-review-tray-submit-${props.epicNumber}`}
          disabled={answered.length === 0}
          loading={submit.loading}
          onClick={() => void submit.run()}
        >
          {tr("epic.review.tray.submit", {
            args: [String(answered.length)],
          })}
        </Button>
      </div>
      {open.map((item) => (
        <EpicReviewTrayItem
          key={item.number}
          epicId={epic.id}
          item={item}
          draft={draftOf(item.number)}
          disabled={submit.loading}
          onChange={(draft) =>
            setDrafts((previous) => ({ ...previous, [item.number]: draft }))
          }
        />
      ))}
    </section>
  );
};

export default EpicReviewTray;
