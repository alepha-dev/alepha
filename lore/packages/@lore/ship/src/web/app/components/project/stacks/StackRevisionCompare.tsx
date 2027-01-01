import { CopyButton } from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { z } from "alepha";
import { useForm, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";

import type { StackRevisionResource } from "../../../../../api/schemas/stackRevisionResourceSchema.ts";
import { StackLineDiff } from "./StackLineDiff.ts";
import StackRevisionDiff from "./StackRevisionDiff.tsx";

export interface StackRevisionCompareProps {
  /** The stack's revisions, newest first. */
  revisions: StackRevisionResource[];
  /** The one shown. */
  revision: number;
}

/**
 * A revision's compose file, compared with the revision before it, or with
 * any other one picked. The first revision shows whole.
 */
const StackRevisionCompare = (props: StackRevisionCompareProps) => {
  const { tr } = useI18n();
  const shown = props.revisions.find((it) => it.number === props.revision);
  const others = props.revisions.filter((it) => it.number !== props.revision);
  const previous = others.find((it) => it.number < props.revision);
  const form = useForm({
    id: `stack-revision-compare-${props.revision}`,
    schema: z.object({ with: z.string().optional() }),
    initialValues: { with: previous ? String(previous.number) : undefined },
    handler: () => {},
  });
  const picked = useFormValues(form).with;

  if (!shown) {
    return null;
  }
  const before = others.find((it) => String(it.number) === picked) ?? previous;
  const lines = StackLineDiff.diff((before ?? shown).compose, shown.compose);
  const count = (kind: "add" | "del") =>
    lines?.filter((it) => it.kind === kind).length ?? 0;

  return (
    <section className="border-t" data-testid="stack-revision-compare">
      <div className="flex min-h-12 items-center gap-2 py-2 ps-4 pe-3">
        <h3 className="font-mono text-xs font-medium">compose.yml</h3>
        {before && lines ? (
          <span className="font-mono text-xs">
            <span className="text-success-text">+{count("add")}</span>{" "}
            <span className="text-danger-text">-{count("del")}</span>
          </span>
        ) : null}
        <div className="ms-auto flex items-center gap-1">
          {others.length > 0 ? (
            <div data-testid="stack-revision-with">
              <Control
                select
                input={form.input.with}
                label=""
                inputProps={{ "aria-label": tr("stacks.revisions.with") }}
                placeholder={tr("stacks.revisions.with")}
                size="sm"
                triggerClassName="w-44"
                items={others.map((it) => ({
                  value: String(it.number),
                  label: tr("stacks.revisions.comparedWith", {
                    args: [String(it.number)],
                  }),
                }))}
              />
            </div>
          ) : null}
          <CopyButton
            value={shown.compose}
            variant="minimal"
            label={tr("stacks.revisions.copy")}
            tooltip
          />
        </div>
      </div>
      <StackRevisionDiff lines={lines} whole={!before} />
    </section>
  );
};

export default StackRevisionCompare;
