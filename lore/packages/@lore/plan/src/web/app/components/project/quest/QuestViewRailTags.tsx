import { useAction, useClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Tags as TagsIcon } from "lucide-react";
import { useState } from "react";

import type { QuestController } from "../../../../../api/controllers/QuestController.ts";
import type { QuestResource } from "../../../../../api/schemas/questResourceSchema.ts";
import RailOverflow from "../../shared/RailOverflow.tsx";
import QuestViewRailRow from "./QuestViewRailRow.tsx";
import QuestViewRailTag from "./QuestViewRailTag.tsx";

/**
 * How many tags the line shows once it is summarised: the others are behind
 * `+N`. One more than this still shows whole, since `+1` would take the place
 * of the tag it hides.
 */
const SUMMARY_TAGS = 2;

export interface QuestViewRailTagsProps {
  quest: QuestResource;
  /**
   * The quest as the server answered a tag's removal.
   */
  onUpdate: (quest: QuestResource) => void;
}

/**
 * The rail's tags block: monospace chips, each removable from the rail.
 *
 * **Removing is the rail's, adding is the drawer's** (#Q4285, at the owner's
 * request). Hovering or focusing a chip shows an "x" drawn over its own
 * text, absolutely positioned, so neither the chip's width nor the row's
 * wrapping moves; a click removes the tag at once. The server takes `tags`
 * on a completed quest too, so this works whatever the status.
 *
 * Adding stays in the edit drawer alone. The rail used to carry an inline
 * `+ tag` that swapped in the create form's chip input, which put a second,
 * differently-shaped editor on a surface whose job is to be read. A removal
 * is one click on what is already there, and needs no editor.
 *
 * **More than three tags keep to one line** (#Q6527): the first two, `+N`,
 * and the Commits row's card (`RailOverflow`) listing every tag, each
 * removable there too.
 */
const QuestViewRailTags = (props: QuestViewRailTagsProps) => {
  const { tr } = useI18n();
  const questApi = useClient<QuestController>();
  const tags = props.quest.tags ?? [];
  const canUpdate = questApi.updateQuestById.can();

  // A refusal reaches the root `ActionErrorToaster`, and the chip stays:
  // only the server's answer changes the quest.
  const remove = useAction<[tag: string], void>(
    {
      handler: async (_ctx, tag) => {
        const updated = await questApi.updateQuestById({
          params: { id: props.quest.id },
          body: { tags: tags.filter((it) => it !== tag) },
        });
        props.onUpdate(updated);
      },
    },
    [questApi, props.quest.id, tags.join(",")],
  );

  // A removal from the card that leaves three tags does not take the card away
  // from under the pointer: the line goes back to showing them all once it
  // closes, or once there is nothing left behind `+N`.
  const [cardOpen, setCardOpen] = useState(false);
  const hidden = tags.length - SUMMARY_TAGS;
  const summarised = hidden > 1 || (cardOpen && hidden > 0);
  // Its card went with the summary, without a close to report.
  if (cardOpen && !summarised) setCardOpen(false);

  const chip = (tag: string, on?: { shrink?: boolean; listed?: boolean }) => (
    <QuestViewRailTag
      key={tag}
      tag={tag}
      shrink={on?.shrink}
      listed={on?.listed}
      removing={remove.loading}
      onRemove={canUpdate ? () => void remove.run(tag) : undefined}
    />
  );

  if (tags.length === 0) {
    return null;
  }

  return (
    // Ruled off from the metadata rows above, matching Reminder and the
    // action rows below. The border lives here rather than on a wrapper at
    // the call site because this returns `null` when the quest has no tags,
    // and a wrapper would leave the separator behind with nothing under it.
    //
    // No top padding: the row brings its own `py-1.5`, so the tags sit
    // under the rule like any other rail row.
    <div className="border-t">
      {/* A rail row like the ones above, label left and chips right (#Q2424).
          It was a label over a line of chips, the one block in the rail laid
          out differently. */}
      <QuestViewRailRow icon={TagsIcon} label={tr("quest.create.tags")}>
        {/* `-my-0.5`: the chips are the standard 20px tint badge, 4px taller
            than the rail's 16px line. They reach 2px into the row's own
            padding on each side, so the Tags row stays the height of every
            other row instead of growing to fit them. */}
        {summarised ? (
          <span className="-my-0.5 flex justify-end">
            <RailOverflow
              summary={
                // A grid, not a flex line: its tracks share the room evenly up
                // to each name's width, so a long tag never crushes the short
                // one beside it.
                <span className="grid min-w-0 auto-cols-[minmax(0,auto)] grid-flow-col gap-1">
                  {tags
                    .slice(0, SUMMARY_TAGS)
                    .map((tag) => chip(tag, { shrink: true }))}
                </span>
              }
              count={tags.length}
              shown={SUMMARY_TAGS}
              label={tr("quest.rail.tags.more", { args: [tags.length] })}
              testId="tags"
              onOpenChange={setCardOpen}
            >
              {tags.map((tag) => (
                <div key={tag} className="flex" data-testid="tags-card-item">
                  {chip(tag, { listed: true })}
                </div>
              ))}
            </RailOverflow>
          </span>
        ) : (
          <span className="-my-0.5 flex flex-wrap justify-end gap-1">
            {tags.map((tag) => chip(tag))}
          </span>
        )}
      </QuestViewRailRow>
    </div>
  );
};

export default QuestViewRailTags;
