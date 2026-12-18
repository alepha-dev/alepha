import { $atom, type Infer, z } from "alepha";

/**
 * Options for the mock checkout endpoints.
 */
export const mockCheckoutOptions = $atom({
  name: "alepha.api.payments.mock-checkout.options",
  schema: z.object({
    allowInProduction: z
      .boolean()
      .describe(
        "Explicitly allow the mock checkout in production. The confirm " +
          "endpoint is an unauthenticated 'mark as paid', an app shipped " +
          "without a real PSP must not silently expose it.",
      )
      .default(false),
  }),
  default: { allowInProduction: false },
  serverOnly: true,
});

export type MockCheckoutOptions = Infer<typeof mockCheckoutOptions.schema>;

declare module "alepha" {
  interface State {
    [mockCheckoutOptions.key]: MockCheckoutOptions;
  }
}
