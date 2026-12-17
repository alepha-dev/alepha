/**
 * Matches React SSR hydration mismatch errors in both production builds
 * (minified error codes `#418`, `#422`, `#423`, `#425`) and development builds.
 *
 * Shared by `ReactRuntimeRules` (which emits `ui.hydration-mismatch`) and
 * browser error reporters (which skip them in recoverable crash listeners so
 * each mismatch produces one violation group instead of both a crash and a
 * violation).
 */
const HYDRATION_CODE_PATTERN =
  /(?:minified react error #|react\.dev\/errors\/|error #)(418|422|423|425)\b/i;

const HYDRATION_DEV_PATTERN =
  /hydration failed|did not match|text content does not match|there was an error while hydrating|hydrated but some attributes|server-rendered html/i;

export const isHydrationMismatchError = (error: unknown): boolean => {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : typeof error === "object" &&
            error !== null &&
            "message" in error &&
            typeof (error as { message?: unknown }).message === "string"
          ? (error as { message: string }).message
          : "";

  if (!message) {
    return false;
  }

  return (
    HYDRATION_CODE_PATTERN.test(message) || HYDRATION_DEV_PATTERN.test(message)
  );
};
