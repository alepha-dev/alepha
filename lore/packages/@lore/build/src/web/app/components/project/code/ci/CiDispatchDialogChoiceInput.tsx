import { Control } from "@alepha/ui/form";
import { z } from "alepha";
import { useForm, useFormValues } from "alepha/react/form";

const choiceSchema = z.object({ value: z.string() });

export interface CiDispatchDialogChoiceInputProps {
  label: string;
  options: string[];
  value: string;
  onChange: (value: string) => void;
}

export const CiDispatchDialogChoiceInput = (
  props: CiDispatchDialogChoiceInputProps,
) => {
  const form = useForm({
    schema: choiceSchema,
    initialValues: { value: props.value },
    handler: () => {},
  });
  const values = useFormValues(form);
  const current = values.value ?? props.value;
  if (current !== props.value) {
    queueMicrotask(() => props.onChange(current));
  }
  return (
    <Control
      input={form.input.value}
      label=""
      inputProps={{ "aria-label": props.label }}
      items={props.options.map((opt) => ({ value: opt, label: opt }))}
    />
  );
};
