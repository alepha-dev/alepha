import { type Infer, z } from "alepha";

export const otlpTraceEnvSchema = z.object({
  OTEL_EXPORTER_OTLP_ENDPOINT: z
    .text({
      secret: false,
      description:
        "Base URL of an OTLP/HTTP receiver (a collector, or a hosted backend such as Grafana Cloud, Honeycomb or Axiom). Spans are posted as JSON to <endpoint>/v1/traces. Unset: no export. Node and Bun only.",
    })
    .optional(),
  OTEL_EXPORTER_OTLP_HEADERS: z
    .text({
      description:
        "Headers sent with every export, as comma-separated key=value pairs with URL-encoded values, e.g. `authorization=Basic%20abc,x-team=ops`.",
    })
    .optional(),
});

declare module "alepha" {
  interface Env extends Partial<Infer<typeof otlpTraceEnvSchema>> {}
}
