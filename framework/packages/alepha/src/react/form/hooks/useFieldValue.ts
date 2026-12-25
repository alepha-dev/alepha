import { useAlepha } from "alepha/react";
import { useState } from "react";

import type { BaseInputField } from "../services/FormModel.ts";
import { useFormListener } from "./useFormListener.ts";

/**
 * Hook to subscribe to a single form field's value.
 * Only re-renders when this specific field changes.
 *
 * @returns A tuple of [value, setValue] similar to useState.
 */
export const useFieldValue = (
  input: BaseInputField,
): [any, (value: any) => void] => {
  const alepha = useAlepha();
  const [value, setValue] = useState(input?.initialValue);

  const formId = input?.form?.id;
  const path = input?.path;

  // Re-subscribed when the path changes, not pinned at mount. An array row's
  // path is its INDEX, so removing a sibling moves every row below it: a
  // subscription taken at mount then listened to the path of whichever row
  // used to sit there.
  useFormListener(() => {
    if (!input?.form || !alepha.isBrowser()) {
      return;
    }

    return alepha.events.on("form:changed", (ev) => {
      if (ev.id === formId && ev.path === path) {
        setValue(ev.value);
      }
    });
  }, [alepha, formId, path]);

  // A moved row renders the value of the row that used to be at this path, so
  // it has to be re-seeded. `initialValue` is recomputed from live form state
  // on every render, so it is what this path holds now - not a mount-time
  // snapshot, despite the name.
  //
  // Same for a model rebuilt through `useForm`'s `deps`: it keeps the path,
  // and the id unless the caller changes it, and a new model emits nothing,
  // so its identity is the only sign that this value belongs to another form.
  //
  // During render, not in an effect: an edit made before the effect ran was
  // overwritten by the value the render had read.
  const form = input?.form;
  const [seeded, setSeeded] = useState({ path, form });
  if (seeded.path !== path || seeded.form !== form) {
    setSeeded({ path, form });
    setValue(input?.initialValue);
  }

  const setFieldValue = (newValue: any) => {
    input.set(newValue);
  };

  return [value, setFieldValue];
};
