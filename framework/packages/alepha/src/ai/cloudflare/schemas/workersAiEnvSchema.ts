import { z } from "alepha";

export const workersAiEnvSchema = z.object({
  AI_BINDING: z.text({
    default: "AI",
    secret: false,
    description:
      "Name of the Workers AI binding (env.AI) the Workers AI provider calls. The Cloudflare build declares it under this name.",
  }),
  AI_GATEWAY_ID: z
    .text({
      secret: false,
      description:
        "Optional Cloudflare AI Gateway id the binding routes its calls through, for logs, caching and rate limits.",
    })
    .optional(),
});
