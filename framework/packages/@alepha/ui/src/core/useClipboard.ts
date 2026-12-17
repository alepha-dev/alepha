import { AlephaError } from "alepha";
import { useCallback, useEffect, useRef, useState } from "react";

import { useToast } from "./useToast.tsx";

export interface UseClipboardOptions {
  /**
   * How long `copied` and `copiedKey` stay active after a successful copy, in
   * milliseconds.
   *
   * @default 1500
   */
  timeout?: number;
  /**
   * Optional success toast shown after the clipboard write resolves. Omitted,
   * no success toast is raised so intentionally silent surfaces stay quiet.
   */
  copiedMessage?: string;
  /**
   * Optional error toast shown if the clipboard write fails. Pass `true` to
   * toast the underlying error message, a string for a custom message, or omit
   * to stay silent on failure.
   */
  errorMessage?: string | boolean;
}

export interface CopyOptions {
  /**
   * Row or item key for multi-row surfaces so only the copied row reports
   * `copiedKey === key`.
   */
  key?: string;
  /**
   * Per-call override for `copiedMessage`.
   */
  copiedMessage?: string;
  /**
   * Per-call override for `errorMessage`.
   */
  errorMessage?: string | boolean;
}

export interface UseClipboardReturn {
  /**
   * Write `text` to the clipboard. Never rejects: resolves `true` on success
   * and `false` if the Clipboard API is unavailable or refuses.
   */
  copy: (text: string, options?: CopyOptions) => Promise<boolean>;
  /**
   * `true` for `timeout` ms after the last successful copy.
   */
  copied: boolean;
  /**
   * The `key` passed to the last successful `copy(text, { key })`, or `null`
   * when idle or copied without a key.
   */
  copiedKey: string | null;
}

/**
 * Copy text to the system clipboard with timed visual feedback, per-key state
 * for multi-row surfaces, unmount timer cleanup, and opt-in toast messages.
 *
 * `copy()` never rejects: on an insecure context or a denied permission it
 * resolves `false` and raises an error toast only when `errorMessage` is set.
 * Success feedback (`copied` and `copiedMessage`) is only shown once the
 * clipboard write has actually resolved.
 */
export const useClipboard = (
  options?: UseClipboardOptions,
): UseClipboardReturn => {
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mountedRef = useRef(true);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = undefined;
      }
    };
  }, []);

  const copy = useCallback(
    async (text: string, callOptions?: CopyOptions): Promise<boolean> => {
      const defaults = optionsRef.current;
      const timeout = defaults?.timeout ?? 1_500;
      const copiedMessage =
        callOptions?.copiedMessage ?? defaults?.copiedMessage;
      const errorMessage = callOptions?.errorMessage ?? defaults?.errorMessage;

      try {
        if (
          typeof navigator === "undefined" ||
          !navigator.clipboard?.writeText
        ) {
          throw new AlephaError("Clipboard API unavailable");
        }
        await navigator.clipboard.writeText(text);
        if (mountedRef.current) {
          setCopied(true);
          setCopiedKey(callOptions?.key ?? null);
          if (timerRef.current) {
            clearTimeout(timerRef.current);
          }
          if (timeout > 0) {
            timerRef.current = setTimeout(() => {
              if (mountedRef.current) {
                setCopied(false);
                setCopiedKey(null);
              }
            }, timeout);
          }
        }
        if (copiedMessage) {
          toast.success(copiedMessage);
        }
        return true;
      } catch (error) {
        if (typeof errorMessage === "string") {
          toast.error(errorMessage);
        } else if (errorMessage === true) {
          toast.error(error instanceof Error ? error.message : String(error));
        }
        return false;
      }
    },
    [toast],
  );

  return { copy, copied, copiedKey };
};
