import { Control } from "@alepha/ui/form";
import type { I18n } from "@lore/core/web";
import { z } from "alepha";
import { useForm } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { Circle, CircleCheck, CircleX, type LucideIcon } from "lucide-react";

import type { FeedbackResource } from "../../../../../api/schemas/feedbackResourceSchema.ts";

export interface ProjectFeedbackStatusSelectProps {
  value: FeedbackResource["status"];
  onChange: (next: FeedbackResource["status"]) => void;
}

/**
 * The status the Feedback list shows: `<Control segmented>` of three icons,
 * no text (#Q4564), each named by a tooltip and its `aria-label` as the
 * band's icon buttons are. #Q4289 had made it a select to leave the band
 * room for the pinned prompts and the bell; three icon segments are about
 * as narrow as that select was, so the room stays. 32px tall at the
 * default size, like the band's icon buttons, so one value spaces the whole
 * band (#Q4449).
 *
 * A one-field form whose change is the pick (#Q4567). It stays mounted
 * across a switch, so the thumb slides from one segment to the next: a
 * status set from elsewhere (an addressed item switching to its own)
 * re-seeds the form through `initialValues`, where a `key` used to remount
 * it, and a fresh control paints its thumb in place.
 */
const ProjectFeedbackStatusSelect = (
  props: ProjectFeedbackStatusSelectProps,
) => {
  const { tr } = useI18n<I18n, "en">();
  const form = useForm({
    schema: z.object({ status: z.enum(FILTERS) }),
    initialValues: { status: props.value },
    keepDirty: false,
    handler: async () => {},
    // Every pick goes up, even one equal to the value last rendered: two
    // quick clicks can land before the list re-renders with the first.
    // `useForm` re-seeds itself when `initialValues` changes, which writes
    // a status set from elsewhere without calling this.
    onChange: (_key, next) => {
      if (next) props.onChange(next as FeedbackResource["status"]);
    },
  });
  return (
    <Control
      segmented
      segmentedVariant="solid"
      input={form.input.status}
      // Named by its `aria-label`, as the band's icon buttons are: no
      // visible label.
      label=""
      triggerClassName="w-auto shrink-0"
      inputProps={{
        "aria-label": tr("feedback.filter.label"),
        "data-testid": "feedback-status-filter",
      }}
      items={FILTERS.map((value) => {
        const Icon = FILTER_ICONS[value];
        return {
          value,
          label: tr(`feedback.filter.${value}` as const),
          icon: <Icon className="size-4 shrink-0" aria-hidden />,
          tooltip: tr(`feedback.filter.${value}` as const),
        };
      })}
    />
  );
};

export default ProjectFeedbackStatusSelect;

/*
 * Order is the triage order, which is also why "all" is gone: the inbox is a
 * queue, and a choice that mixes the three states back together answers a
 * reporting question on a screen built for acting on one item at a time.
 */
const FILTERS = ["pending", "accepted", "rejected"] as const;

/*
 * The same three glyphs `ProjectFeedbackCard.statusIcon` puts on each row,
 * `ProjectFeedbackEmptyState` puts in its tile and the detail's status chip
 * carries, so the filter, the rows it filters to and the pane beside them are
 * one vocabulary.
 */
const FILTER_ICONS: Record<FeedbackResource["status"], LucideIcon> = {
  pending: Circle,
  accepted: CircleCheck,
  rejected: CircleX,
};
