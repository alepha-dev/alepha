import { $atom, type Infer, z } from "alepha";

/**
 * Local SMS provider configuration atom.
 *
 * An atom rather than a constructor argument, which is what it used to be:
 * nothing constructs this provider by hand (the module registers it as the
 * default `SmsProvider`), so the argument was unreachable and the directory
 * was in practice a constant. Anything wanting to read it - `DATA_DIR` below,
 * and the devtools outbox - had no way to, and hardcoded the same string a
 * second time.
 */
export const localSmsOptions = $atom({
  name: "alepha.sms.local.options",
  schema: z.object({
    directory: z
      .string()
      .describe(
        "Directory path where SMS files will be stored. Empty: <DataDirectory.root>/sms.",
      ),
  }),
  default: {
    directory: "",
  },
  serverOnly: true,
});

export type LocalSmsProviderOptions = Infer<typeof localSmsOptions.schema>;

declare module "alepha" {
  interface State {
    [localSmsOptions.key]: LocalSmsProviderOptions;
  }
}
