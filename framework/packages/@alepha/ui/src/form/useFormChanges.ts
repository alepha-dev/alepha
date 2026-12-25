import type { ZObject } from "alepha";
import { useAlepha } from "alepha/react";
import { type FormModel, useFormListener } from "alepha/react/form";
import { useReducer } from "react";

/**
 * How many fields of a form hold an unsaved edit, kept current as they
 * change. Always 0 while `enabled` is false, and then it listens to nothing.
 */
export const useFormChanges = (
  form: FormModel<ZObject>,
  enabled: boolean,
): number => {
  const alepha = useAlepha();
  const [, refresh] = useReducer((n: number) => n + 1, 0);

  useFormListener(() => {
    if (!enabled) return;
    const changed = (event: { id: string }) => {
      if (event.id === form.id) refresh();
    };
    const offs = [
      alepha.events.on("form:changed", changed),
      alepha.events.on("form:reset", changed),
      alepha.events.on("form:submit:success", changed),
    ];
    return () => {
      for (const off of offs) off();
    };
  }, [alepha, form, enabled]);

  return enabled ? form.changedFields().length : 0;
};
