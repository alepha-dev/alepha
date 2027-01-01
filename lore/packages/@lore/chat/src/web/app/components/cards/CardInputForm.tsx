import { Button } from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import {
  type CardAnswerInput,
  type CardChoiceBlock,
  type CardFieldBlock,
  type CardFormBlock,
  CardFormat,
} from "@lore/core/schemas";
import { z } from "alepha";
import { useForm } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { useMemo } from "react";

export interface CardInputFormProps {
  /**
   * A choice of several options, a field or a form: what needs a submit.
   */
  block: CardChoiceBlock | CardFieldBlock | CardFormBlock;
  /**
   * What the panel's heading asks: a label saying the same is not drawn
   * again, and still names its field.
   */
  question: string;
  loading: boolean;
  onAnswer: (input: CardAnswerInput) => Promise<unknown>;
}

/**
 * The inputs of a card that a member fills in, then sends (#E249): a choice
 * of several options as checkboxes, a field, or a form's fields, each a
 * `Control` bound to a form built from the block.
 */
const CardInputForm = (props: CardInputFormProps) => {
  const { tr } = useI18n();
  const block = props.block;
  const fields = useMemo(
    () =>
      block.type === "choice"
        ? []
        : block.type === "field"
          ? [block]
          : block.fields,
    [block],
  );
  const schema = useMemo(() => {
    if (block.type === "choice") {
      return z.object({
        choice: z.array(
          z.enum(block.options.map((it) => it.label) as [string, ...string[]]),
        ),
      });
    }
    return z.object(
      Object.fromEntries(
        fields.map((field) => {
          const base =
            field.input === "number"
              ? z.number()
              : // A line is 256 at most, past which `Control` draws a
                // textarea; a textarea takes the 2000 the server allows.
                z.text({
                  maxLength: field.input === "textarea" ? 2000 : 256,
                });
          return [field.name, field.required ? base : base.optional()];
        }),
      ),
    );
  }, [block, fields]);
  const form = useForm(
    {
      schema: schema as ReturnType<typeof z.object>,
      initialValues: (block.type === "choice" ? { choice: [] } : {}) as never,
      handler: async (values: Record<string, unknown>) => {
        await props.onAnswer(
          block.type === "choice"
            ? { choice: values.choice as string[] }
            : { values },
        );
      },
    },
    [schema],
  );
  const recommended =
    block.type === "choice" ? CardFormat.recommendedIndex(block) : undefined;
  const inputs = form.input as Record<string, never>;
  return (
    <form
      {...form.props}
      className="flex flex-col gap-3"
      data-testid="card-input-form"
    >
      {block.type === "choice" ? (
        <Control
          input={inputs.choice!}
          label={block.label === props.question ? "" : block.label}
          inputProps={{ "aria-label": block.label }}
          checkboxes
          items={block.options.map((it, index) => {
            // A checkbox row takes text alone: the tag's word leads what
            // describes the option.
            const description = [
              index === recommended ? tr("common.recommended") : undefined,
              it.description,
            ]
              .filter(Boolean)
              .join(" · ");
            return {
              value: it.label,
              label: it.label,
              ...(description ? { description } : {}),
            };
          })}
          disabled={props.loading}
        />
      ) : (
        fields.map((field) => (
          <Control
            key={field.name}
            input={inputs[field.name]!}
            label={field.label === props.question ? "" : field.label}
            inputProps={{ "aria-label": field.label }}
            {...(field.input === "textarea" ? { area: true, rows: 3 } : {})}
            {...(field.placeholder ? { placeholder: field.placeholder } : {})}
            disabled={props.loading}
          />
        ))
      )}
      <div>
        <Button type="submit" loading={props.loading}>
          {block.submit ?? tr("chat.card.send")}
        </Button>
      </div>
    </form>
  );
};

export default CardInputForm;
