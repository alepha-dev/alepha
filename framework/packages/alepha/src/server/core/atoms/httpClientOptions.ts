import { $atom, type Infer, z } from "alepha";

/**
 * Options of every `HttpClient`.
 */
export const httpClientOptions = $atom({
  name: "alepha.server.http.client.options",
  schema: z.object({
    timeout: z
      .union([z.integer(), z.literal(false)])
      .describe(
        "Milliseconds a server-side `fetch` may take, headers and body, before it rejects with a TimeoutError. `false` or 0 disables it. A call's own `timeout` wins. Never applies to `fetchAction` nor in the browser.",
      )
      .optional(),
    networkRetries: z
      .integer()
      .describe(
        "How many times a GET or HEAD is sent again when no HTTP answer came back (a connection reset, a DNS failure). Never a write, an aborted or timed out call, nor an HTTP error, which is an answer. 0 by default.",
      )
      .optional(),
    edgeRetries: z
      .integer()
      .describe(
        "How many times a call is sent again when an intermediate edge or proxy answers with a gateway error page (502, 503, 504, 520-527, 530) whose body is not the app's JSON error shape. Never retries a 4xx, a 500, an app JSON error, an aborted or timed-out call, or a non-replayable stream body. 0 by default.",
      )
      .optional(),
  }),
  default: {
    timeout: 30_000,
    networkRetries: 0,
    edgeRetries: 0,
  },
});

export type HttpClientOptions = Infer<typeof httpClientOptions.schema>;

declare module "alepha" {
  interface State {
    [httpClientOptions.key]: HttpClientOptions;
  }
}
