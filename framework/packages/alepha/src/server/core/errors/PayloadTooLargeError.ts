import { HttpError } from "./HttpError.ts";

/**
 * The request payload exceeds the server's configured size limit.
 */
export const PayloadTooLargeError = HttpError.extend({
  name: "PAYLOAD_TOO_LARGE",
  default: { status: 413 },
  message: "Payload too large",
});

export type PayloadTooLargeError = InstanceType<typeof PayloadTooLargeError>;
