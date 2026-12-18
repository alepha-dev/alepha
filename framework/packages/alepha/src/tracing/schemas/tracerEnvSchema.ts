import { type Infer, z } from "alepha";

export const tracerEnvSchema = z.object({
  TRACING_SAMPLE_RATIO: z
    .number()
    .meta({ min: 0, max: 1, secret: false })
    .describe(
      "Share of new traces recorded, from 0 to 1. Decided once at the root; a continued trace follows the sampled flag of its traceparent. Forced to 1 while the memory sink is on (dev, specs).",
    )
    .default(1),
});

declare module "alepha" {
  interface Env extends Partial<Infer<typeof tracerEnvSchema>> {}
}
