import { z } from "alepha";

/**
 * Environment variables for Brevo configuration.
 */
export const brevoEmailEnvSchema = z.object({
  BREVO_API_KEY: z.text({
    description: "Brevo API key for transactional email",
  }),
  EMAIL_FROM: z.text({
    // On the From header of every mail this app sends.
    secret: false,
    description: "Default sender email address",
  }),
});
