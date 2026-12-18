import { z } from "alepha";

export const aiEnvSchema = z.object({
  AI_MODEL: z
    .text({
      secret: false,
      description:
        "Model id the vendor provider sends when a request names none, for example `claude-sonnet-5-5` or `@cf/meta/llama-4-scout-17b-16e-instruct`. The framework ships no fallback model id, so a vendor provider without one fails at start.",
    })
    .optional(),
  AI_API_KEY: z
    .text({
      description:
        "API key of the vendor (Anthropic, OpenAI, OpenRouter, the Workers AI REST API). Unused by the in-memory provider and by the Workers AI binding.",
    })
    .optional(),
  AI_BASE_URL: z
    .text({
      secret: false,
      description:
        "Base URL in place of the default endpoint of the vendor, to go through Cloudflare AI Gateway, a local Ollama or any compatible endpoint.",
    })
    .optional(),
});
