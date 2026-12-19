import { cn } from "@alepha/ui";
import { type I18nProvider, useI18n } from "alepha/react/i18n";

import type { ProjectActivityRow } from "../../../../../api/schemas/projectActivityRowSchema.ts";
import { capabilityRegistry } from "../../../helpers/capabilityRegistry.ts";

export interface ActivityDetailsProps {
  /**
   * The audit row's `metadata`, as written by its `$audit` call site.
   */
  metadata: ProjectActivityRow["metadata"];
  className?: string;
}

/**
 * What an activity row changed, in one line, or nothing when the row does not
 * say.
 *
 * Shared by the project's Activity table (its Details column), the Dashboard
 * Activity tile, and Home's expanded activity line, so every surface reads an
 * event the same way.
 */
export const ActivityDetails = (props: ActivityDetailsProps) => {
  const { tr } = useI18n();
  const detail = resolveActivityDetails(tr, props.metadata);
  if (!detail) {
    return null;
  }
  return (
    <span
      className={cn(
        detail.warning ? "text-warning-text" : "text-muted-foreground",
        "text-xs",
        props.className,
      )}
    >
      {detail.text}
    </span>
  );
};

export interface ResolvedActivityDetail {
  text: string;
  warning?: boolean;
}

/**
 * Resolves an audit row's `metadata` to a single localized summary line, or
 * `undefined` when the row carries no displayable detail.
 */
export const resolveActivityDetails = (
  tr: I18nProvider["tr"],
  metadata: ProjectActivityRow["metadata"],
): ResolvedActivityDetail | undefined => {
  // A capability row names the switch and its new state. It has no `fields`,
  // because nothing on the project row changed - the event is a
  // `project_capabilities` row appearing or going.
  //
  // A row may also name an `option`: the Support capability's rows were
  // rewritten to `plan` with `option: "feedback"` when #E143 folded it into
  // Plan, so an old event still reads as Feedback being turned on or off.
  const capability = metadata?.capability;
  if (typeof capability === "string") {
    const descriptor = capabilityRegistry.find(capability);
    const optionKey = metadata?.option;
    const option =
      typeof optionKey === "string"
        ? descriptor?.options.find((it) => it.key === optionKey)
        : undefined;
    const label = option
      ? tr(option.labelKey)
      : descriptor
        ? tr(descriptor.labelKey)
        : capability;
    return {
      text: tr(
        metadata?.enabled
          ? "activity.capability.enabled"
          : "activity.capability.disabled",
        {
          args: [label],
        },
      ),
    };
  }

  // An instance admin who joined from /admin (#Q4538): said in words, so a
  // member reads it as an admin entering rather than an invitation.
  if (metadata?.instanceAdmin === true) {
    return {
      text: tr("activity.member.instanceAdmin", {
        args: [String(metadata?.rankName ?? metadata?.rank ?? "")],
      }),
      warning: true,
    };
  }

  // An epic review filed (#E121): how many of each kind it held.
  const questions = metadata?.questions;
  if (typeof questions === "number") {
    return {
      text: tr("activity.review.filed", {
        args: [
          String(questions),
          String(metadata?.decisions ?? 0),
          String(metadata?.changes ?? 0),
        ],
      }),
    };
  }

  // An answer to one review item: which, and what became of it.
  const outcome = metadata?.outcome;
  const item = metadata?.item;
  if (typeof outcome === "string" && typeof item === "number") {
    return {
      text:
        outcome === "overturned"
          ? tr("activity.review.overturned", {
              args: [String(item), String(metadata?.replacement ?? "")],
            })
          : outcome === "waived"
            ? tr("activity.review.waived", { args: [String(item)] })
            : tr("activity.review.answered", { args: [String(item)] }),
    };
  }

  // A host the project lost, whose prompts let go of it (#Q4652).
  const unpinned = metadata?.unpinned;
  if (Array.isArray(unpinned) && unpinned.length > 0) {
    return {
      text: tr("activity.host.unpinned", { args: [unpinned.join(", ")] }),
    };
  }

  const fields = metadata?.fields;
  if (!Array.isArray(fields) || fields.length === 0) {
    return undefined;
  }
  return {
    text: tr("activity.fields", { args: [fields.join(", ")] }),
  };
};
