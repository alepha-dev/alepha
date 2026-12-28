import { useEffect, useSyncExternalStore } from "react";

export type PhoneNumbers = typeof import("./phoneNumbers.ts");

/**
 * The module once it is here, shared by every phone field of the page.
 */
let phoneNumbers: PhoneNumbers | undefined;
let loading: Promise<void> | undefined;
const waiting = new Set<() => void>();

/**
 * Load what a phone field knows about numbers. Safe to call any number of
 * times. A failed download is forgotten, so the next call asks again: the
 * field stays a plain phone input meanwhile, which still takes a number.
 */
export const loadPhoneNumbers = (): Promise<void> => {
  loading ??= load();
  return loading;
};

const load = async (): Promise<void> => {
  try {
    phoneNumbers = await import("./phoneNumbers.ts");
    for (const notify of waiting) notify();
  } catch {
    loading = undefined;
  }
};

const subscribe = (notify: () => void): (() => void) => {
  waiting.add(notify);
  return () => waiting.delete(notify);
};

/**
 * `phoneNumbers.ts`, loaded when the first phone field mounts, and
 * `undefined` until then. Always `undefined` on the server and while
 * hydrating, so both draw the same plain input.
 */
export const usePhoneNumbers = (): PhoneNumbers | undefined => {
  useEffect(() => {
    void loadPhoneNumbers();
  }, []);
  return useSyncExternalStore(
    subscribe,
    () => phoneNumbers,
    () => undefined,
  );
};
