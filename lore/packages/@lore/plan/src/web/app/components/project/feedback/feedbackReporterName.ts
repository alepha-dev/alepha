import type { FeedbackResource } from "../../../../../api/schemas/feedbackResourceSchema.ts";

/**
 * The reporter as the trust menu and its confirmation name them (#Q4725):
 * their name, then their username, then the caller's fallback.
 */
export const feedbackReporterName = (
  feedback: FeedbackResource,
  fallback: string,
): string => feedback.reporter?.name || feedback.reporter?.username || fallback;
