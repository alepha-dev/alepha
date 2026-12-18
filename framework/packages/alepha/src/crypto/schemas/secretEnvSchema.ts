import { z } from "alepha";

export const DEFAULT_SECRET_KEY_VALUE = "change-me-in-production";

export const secretEnvSchema = z.object({
  APP_SECRET: z.text({
    // The literal of DEFAULT_SECRET_KEY_VALUE, spelled out because the
    // generated docs print this text as the default.
    default: "change-me-in-production",
    description:
      "The secret key used for signing JWTs, encrypting cookies, and other security features.",
  }),
  APP_SECRET_FILE: z
    .text({
      description:
        "Path to a file holding APP_SECRET. Read on boot, and generated on first boot when the file does not exist. For self-hosted images, which cannot ship a baked secret.",
    })
    .optional(),
});
