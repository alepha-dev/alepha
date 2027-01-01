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
import { type KeyboardEvent, useEffect, useRef, useState } from "react";

import type { EpicController } from "../../../../../../api/controllers/EpicController.ts";
import type { EpicReviewController } from "../../../../../../api/controllers/EpicReviewController.ts";
import {
  EpicReviewTrayAnswers,
  type EpicReviewTrayDraft,
} from "./EpicReviewTrayAnswers.ts";
import EpicReviewTrayItem from "./EpicReviewTrayItem.tsx";
import EpicReviewTraySteps from "./EpicReviewTraySteps.tsx";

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
 * One item is on screen at a time, with steps to move between them (#Q6831).
 * Submit waits for the last step, and records only the items the member was
 * shown: a recommended suggestion is picked from the start, and would
 * otherwise answer a question nobody read.
 *
 * Its header stays in view while a long question scrolls under it: the card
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

  // The item on screen, by its number: one answered elsewhere leaves the list
  // while the tray is open. When it is the one that left, the item now at its
  // position takes its place.
  const [place, setPlace] = useState<{ number?: number; index: number }>({
    index: 0,
  });
  const found = open.findIndex((item) => item.number === place.number);
  const index =
    found >= 0 ? found : Math.max(0, Math.min(place.index, open.length - 1));
  const current = open[index];
  if (current && (current.number !== place.number || index !== place.index)) {
    setPlace({ number: current.number, index });
  }
  const [seen, setSeen] = useState<number[]>([]);
  if (current && !seen.includes(current.number)) {
    setSeen([...seen, current.number]);
  }
  const answered = open.filter(
    (item) =>
      seen.includes(item.number) &&
      EpicReviewTrayAnswers.answerOf(item, draftOf(item.number), joiner),
  );
  const show = (number: number | undefined) => {
    if (number !== undefined) setPlace((was) => ({ ...was, number }));
  };
  // An item starts at its top, whatever was scrolled on the one before. Its
  // parent is what scrolls (`ComposerTray`), and may hold other entries.
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    const scroller = section.current?.parentElement;
    if (!section.current || !scroller) return;
    const above =
      scroller.getBoundingClientRect().top -
      section.current.getBoundingClientRect().top;
    if (above > 0) scroller.scrollTop -= above;
  }, [current?.number]);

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

  if (!epic || !writable || !current) return null;
  const blockers = open.filter((item) => item.kind === "blocker").length;
  const last = index === open.length - 1;
  // Enter held on Next would walk to Submit, which takes its place, and press
  // it: a held key presses once.
  const holdNoKey = (event: KeyboardEvent) => {
    if (event.repeat) event.preventDefault();
  };
  const submitButton = (
    <Button
      onKeyDown={holdNoKey}
      size="sm"
      intent="primary"
      data-testid={`epic-review-tray-submit-${props.epicNumber}`}
      disabled={answered.length === 0}
      loading={submit.loading}
      onClick={(event) => {
        // The second click of a double click on Next, which was here.
        if (event.detail > 1) return;
        void submit.run();
      }}
    >
      {tr("epic.review.tray.submit", { args: [String(answered.length)] })}
    </Button>
  );

  return (
    <section
      ref={section}
      data-testid={`epic-review-tray-${props.epicNumber}`}
      aria-label={tr("epic.review.tray.title", {
        args: [formatReference("epic", epic.number)],
      })}
      className="bg-card overflow-clip rounded-lg border shadow-sm"
    >
      <div className="chrome sticky top-0 z-10 space-y-2 border-b px-3 py-2">
        <div className="flex items-center gap-2">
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
          {open.length === 1 && submitButton}
        </div>
        {open.length > 1 && (
          <div className="flex items-center gap-2">
            <EpicReviewTraySteps
              steps={open.map((item) => ({
                number: item.number,
                answered: answered.includes(item),
              }))}
              current={index}
              onSelect={show}
              disabled={submit.loading}
            />
            <Button
              size="sm"
              variant="minimal"
              data-testid={`epic-review-tray-back-${props.epicNumber}`}
              disabled={index === 0 || submit.loading}
              onClick={() => show(open[index - 1]?.number)}
            >
              {tr("epic.review.tray.back")}
            </Button>
            {last ? (
              submitButton
            ) : (
              <Button
                onKeyDown={holdNoKey}
                size="sm"
                intent="primary"
                data-testid={`epic-review-tray-next-${props.epicNumber}`}
                disabled={submit.loading}
                onClick={() => show(open[index + 1]?.number)}
              >
                {tr("epic.review.tray.next")}
              </Button>
            )}
          </div>
        )}
      </div>
      <EpicReviewTrayItem
        key={current.number}
        epicId={epic.id}
        item={current}
        draft={draftOf(current.number)}
        disabled={submit.loading}
        onChange={(draft) =>
          setDrafts((previous) => ({ ...previous, [current.number]: draft }))
        }
      />
    </section>
  );
};

export default EpicReviewTray;
