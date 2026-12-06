import { z } from "alepha";

import { sigilConfig } from "./shared/schemas/sigilConfig.ts";

/**
 * Sigil configuration, read from the app's server env.
 *
 * **`SIGIL_KEY` and `SIGIL_SINK` are the two variables an app needs**, and
 * the key is the only secret. Nothing is ever sent without both: the key
 * names its own project, and the sink names the Lore instance that issued it.
 * There is no default sink (#Q4778). An app that sets neither still captures
 * locally and hands aggregated errors to its own logger, phoning home to
 * nothing. That is the headless case, and it stays the default.
 *
 * `SIGIL_SINK` is one flat name because it is set once, before anything works,
 * by someone standing up their own instance, and it is a URL rather than a
 * switch. It lived inside `SIGIL_CONFIG` for a while as a `sink` field, and the
 * rename reached the schema and nothing an operator reads: the sink's own
 * enrolment copy and this package's README both went on saying `SIGIL_SINK`
 * until the field came back.
 *
 * `SIGIL_CONFIG` is one JSON object rather than a variable per switch, and is
 * entirely optional. See {@link sigilConfig} for why the switches belong
 * together and why they are not fetched from the sink.
 *
 * `SIGIL_SALT_ROTATION` picks how long a visitor hash lives (a month by
 * default), see `sigilVisitorPeriod`.
 *
 * `SIGIL_SALT` is an override, not a requirement. The visitor salt falls back
 * to `APP_SECRET`, which Alepha already refuses to leave at its built-in
 * default in production, so the hash is unguessable with no configuration at
 * all. Set this only to decouple the two: rotating `APP_SECRET` otherwise
 * restarts the period's visitor count, which is academic given that rotation also
 * invalidates every session.
 *
 * @example
 * ```
 * SIGIL_KEY=sg_my-app_…
 * SIGIL_SINK=https://lore.example.com
 * SIGIL_CONFIG={"vitals":false,"feedbackButton":"hidden"}
 * ```
 */
export const sigilEnv = z.object({
  /**
   * Optional, and inert on its own. Every field is a switch over what this app
   * collects, and each already has the answer an unconfigured app wants.
   *
   * Declassified: none of it is a secret. The switches describe what the app
   * collects, which it announces by collecting it. Nothing here authorizes
   * anything. Being a plaintext binding is what makes it editable in a deploy
   * dashboard, which is the whole reason it is one variable and not a fetch
   * from the sink.
   */
  SIGIL_CONFIG: sigilConfig.meta({ secret: false }).optional(),
  SIGIL_KEY: z.text({
    default: "",
    description:
      "Per-app enrolment key issued by the sink, shaped `sg_<project>_<secret>` - secret, server-only. Absent = capture locally, send nothing.",
  }),
  /**
   * Where to report: the origin of the Lore instance that issued the key.
   *
   * Required to send anything. There is no default (#Q4778): a default would
   * send an app's telemetry to an instance its operator never chose. Lore
   * writes it into every copy it deploys with a sigil.
   *
   * Not a secret, and declared plaintext so a deploy dashboard shows it. An
   * operator who cannot see which origin their app reports to cannot notice
   * that it is the wrong one.
   */
  SIGIL_SINK: z.text({
    default: "",
    secret: false,
    description:
      "Origin of the Lore instance this app reports to, e.g. https://lore.example.com. Required to send anything; there is no default.",
  }),
  SIGIL_SALT: z.text({
    default: "",
    description:
      "Overrides the secret salting the visitor hash - server-only. Falls back to APP_SECRET when unset.",
  }),
  /**
   * How long one visitor hash lives: a UTC calendar `month` (the default),
   * an ISO `week` or a UTC `day`. A visitor is counted once per period, so a
   * month is what makes a monthly visitor count exact; a shorter period
   * trades that for an identifier that lives less long.
   */
  SIGIL_SALT_ROTATION: z
    .enum(["month", "week", "day"])
    .meta({ lowercase: true, secret: false })
    .describe(
      "Period of the visitor hash: month (default), week or day, all UTC.",
    )
    .default("month"),
});
