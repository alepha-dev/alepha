import type { ZObject } from "alepha";
import { useAlepha } from "alepha/react";
import { useRouter, useRouterState } from "alepha/react/router";
import { useEffect, useRef } from "react";

import type { FormModel } from "../services/FormModel.ts";
import { useFormListener } from "./useFormListener.ts";

export interface UseFormQuerySyncOptions<TKey extends string> {
  /**
   * Form field keys to mirror to/from the URL query. Fields not listed
   * here stay local to the form and never leak into the address bar.
   */
  keys: readonly TKey[];
}

/**
 * Two-way bind a `useForm` instance to the URL query params, keyed
 * per-field (so the URL stays human-readable: `?status=new&zone=ops`).
 *
 * Direction 1 - URL → form:
 * - On mount AND every time one of the watched query keys changes
 *   (typically via browser back/forward or external `router.push`),
 *   call `form.input[key].set(value)` for each listed key. Missing /
 *   empty params clear the field (set to `undefined`).
 *
 * Direction 2 - form → URL:
 * - Subscribe to the form's `form:changed` event for the listed keys.
 *   Each emission writes the current values for all listed keys to the
 *   URL via `router.setQueryParams` (replace-state, no history spam).
 *   Empty values (`undefined` / `""`) are stripped from the URL so the
 *   address bar stays clean.
 *
 * Replaces ad-hoc `localStorage` filter persistence: the URL becomes
 * the canonical store, so the view is shareable via copy-paste and
 * navigable via back/forward.
 *
 * @example
 * const form = useForm({
 *   schema: z.object({ status: z.string(), q: z.string() }),
 *   handler: () => {},
 * });
 * useFormQuerySync(form, { keys: ["status", "q"] });
 *
 * @public No caller in this repository, and that is fine: it is a hook for
 * applications, exported from `alepha/react/form` and covered by its own
 * spec. Do not delete it for being unreferenced.
 */
export const useFormQuerySync = <T extends ZObject, TKey extends string>(
  form: FormModel<T>,
  options: UseFormQuerySyncOptions<TKey>,
): void => {
  const alepha = useAlepha();
  const router = useRouter<any>();
  const state = useRouterState();
  const keys = options.keys;

  // URL → form. Recompute a stable signature of the watched slice of
  // router.query so the effect fires precisely when it changes.
  const querySig = keys
    .map((k) => {
      const raw = state.query?.[k];
      return typeof raw === "string" ? raw : "";
    })
    .join("\u0000");

  // First-mount semantics differ from later URL changes: when the URL
  // is empty AND the form has an initial value (e.g. status: "new"),
  // preserve that initial value: and write it back to the URL so the
  // URL becomes the source of truth from then on. Without this guard
  // the mount would clear the form's defaults, defeating the whole
  // "default lane" pattern.
  const initialized = useRef(false);
  // The watched keys edited once the form was on screen and before the first
  // run below, which reads a URL older than them: the edit wins.
  const editedBefore = useRef(new Set<string>());
  // The slice last read. `StrictMode` runs the effect a second time for the
  // same one, which by then is older than what the first run left.
  const readSig = useRef<string>(undefined);
  useEffect(() => {
    if (readSig.current === querySig) return;
    readSig.current = querySig;
    const isFirstRun = !initialized.current;
    // Copied before the loop: what its own `set` leads another field to
    // write is not an edit, and the URL still has the last word on it.
    const edited = new Set(isFirstRun ? editedBefore.current : []);
    const values = form.currentValues;
    const missingInitials: Record<string, string> = {};
    const cleared: string[] = [];
    for (const key of keys) {
      const raw = state.query?.[key];
      const next = typeof raw === "string" && raw !== "" ? raw : undefined;
      const current = values[key];
      if (edited.has(key)) {
        if (current != null && current !== "") {
          missingInitials[key] = String(current);
        } else {
          cleared.push(key);
        }
        continue;
      }
      if (
        isFirstRun &&
        next === undefined &&
        current != null &&
        current !== ""
      ) {
        // URL missing this key on first mount but the form has a
        // default: keep the default, queue it to be written below.
        missingInitials[key] = String(current);
        continue;
      }
      // Skip when already in sync: it avoids bouncing between form:changed
      // and setQueryParams, and re-triggering subscribers.
      if ((current ?? undefined) !== next) {
        const input = (form.input as Record<string, any>)[key];
        if (input && typeof input.set === "function") {
          input.set(next);
        }
      }
    }
    initialized.current = true;
    if (Object.keys(missingInitials).length > 0 || cleared.length > 0) {
      // Merge with whatever URL params ARE present so we don't clobber
      // unrelated keys the page also uses: the updater form receives the
      // current query, so params this form doesn't own survive.
      router.setQueryParams((current: Record<string, any>) => {
        const next = { ...current, ...missingInitials };
        for (const key of cleared) {
          delete next[key];
        }
        return next;
      });
    }
    // querySig is the meaningful trigger; form/keys/router are stable.
  }, [querySig]);

  // form → URL. Listen for changes on the watched keys only.
  useFormListener(() => {
    if (!alepha.isBrowser()) return;
    return alepha.events.on("form:changed", (e: any) => {
      if (e.id !== form.id) return;
      // `FormModel` always slash-prefixes the path (`/status`), while `keys`
      // holds bare field names.
      const path = typeof e.path === "string" ? e.path.replace(/^\//, "") : "";
      if (!keys.includes(path as TKey)) return;

      if (!initialized.current) {
        // The first run above writes it, once it has read the other keys from
        // the URL: written here, they would be taken off it as empty.
        if (!e.initial) editedBefore.current.add(path);
        return;
      }

      const values = form.currentValues;

      // Replace-state (default): filters shouldn't pollute history.
      router.setQueryParams((current: Record<string, any>) => {
        // Merge: the page owns query params this form knows nothing about.
        const next: Record<string, any> = { ...current };
        for (const key of keys) {
          const value = values[key];
          if (value != null && value !== "") {
            next[key] = String(value);
          } else {
            delete next[key];
          }
        }
        return next;
      });
    });
  }, [alepha, form, router]);
};
