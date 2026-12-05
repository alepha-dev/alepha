import { $error } from "alepha";

/**
 * An email a provider could not send.
 */
export const EmailError = $error({
  name: "EMAIL",
  message: "Failed to send email",
});

export type EmailError = InstanceType<typeof EmailError>;

/**
 * The provider refused this recipient for good: it holds the address on its
 * own suppression list (repeated bounces, a spam report), so every retry
 * fails the same way.
 *
 * A permanent failure, unlike its parent: a caller that queues mail should
 * stop sending to the address rather than retry, and need not log it as an
 * error, since nothing is broken on our side.
 */
export const EmailRecipientRejectedError = EmailError.extend({
  name: "EMAIL_RECIPIENT_REJECTED",
  message: "The email provider refuses this recipient permanently",
});

export type EmailRecipientRejectedError = InstanceType<
  typeof EmailRecipientRejectedError
>;
