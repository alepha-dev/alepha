import { type Infer, z } from "alepha";

/**
 * What a project event's notification renders (#Q3890): the fixed message
 * of its event, the project, and the link.
 */
export const projectEventNotificationSchema = z.object({
  projectTitle: z.string(),
  title: z.string(),
  text: z.string(),
  href: z.string(),
  url: z.string(),
  scope: z.string(),
  /**
   * The notification channel posted to (#Q3891), for the Discord template.
   */
  channelId: z.string().max(64).optional(),
  /**
   * Semantic status pill resolved from the event catalog at delivery (#Q5407,
   * #Q5405). Optional so jobs queued before the deploy still render.
   */
  badge: z
    .object({
      tone: z.enum(["error", "warning", "success"]),
      label: z.string(),
    })
    .optional(),
  /**
   * Link to the project's Notifications settings filtered to the reader
   * (`?mine=1`, #Q5404, #Q5405). Optional for queued-job compatibility.
   */
  manageUrl: z.string().optional(),
  /**
   * On a push whose message goes to the inbox too, when the event happened:
   * the two are sent apart, so the count on the app's icon adds this one
   * itself when the inbox does not hold it yet (#Q6157).
   */
  inboxAt: z.string().optional(),
  /**
   * What the event quotes, so its inbox message can be found again once that
   * is deleted (#Q6194).
   */
  source: z.string().max(64).optional(),
});

export type ProjectEventNotification = Infer<
  typeof projectEventNotificationSchema
>;
