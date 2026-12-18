import { z } from "alepha";

export const notificationWebhookEnvSchema = z.object({
  BREVO_WEBHOOK_SECRET: z
    .text({
      description:
        "Shared secret Brevo must present on its transactional webhook, as ?secret= on the URL you register. Unset means the webhook route refuses every call.",
    })
    .optional(),
});
