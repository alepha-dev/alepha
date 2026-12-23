import { z } from "alepha";
import { $parameter } from "alepha/api/parameters";

/**
 * The bounds a deploy runs inside.
 *
 * ## ⚠️ Why these two and not the three the plan started with
 *
 * The original bound `sleepAfter`, `max_instances` and a poll step's `maxRuns`
 * into one decision. The first two were CONTAINER knobs and went with the
 * container; the poll step went with it too, because an in-process runner
 * writes its own rows and has nothing to poll.
 *
 * What survives is what each Lore replica still needs to bound concurrent
 * deploys and catch wedged runs.
 */
export class DeployLimits {
  /**
   * How many deploys may run at once in one replica (#Q5324).
   *
   * Each deploy holds an unpacked server bundle and its modules in memory
   * alongside web traffic, so bounding per-replica concurrency keeps bursts
   * queued cleanly rather than exhausting container RAM.
   */
  public static readonly DEFAULT_CONCURRENCY = 4;

  /**
   * How long one run may take before it is abandoned.
   *
   * A wedged deploy that holds a `$job` execution open forever is worse than a
   * failed one: the row stays `running`, the UI follows it, and the operator
   * cannot retry. Ten minutes is far past a real deploy - 5 to 15 seconds for a
   * redeploy, under a minute for a cold one with assets - and short enough that
   * a wedge is noticed the same day.
   */
  public static readonly DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;

  /**
   * The most a run may be given, whatever an admin sets (#Q5324).
   *
   * Thirty minutes leaves headroom for large cold deploys and multi-step
   * migrations while keeping `DeployJobs.RUN_TIMEOUT_MS` (`MAX_TIMEOUT_MS +
   * 60_000`) and the abandoned-run sweep tightly bounded.
   */
  public static readonly MAX_TIMEOUT_MS = 30 * 60 * 1000;

  /**
   * Overridable from `/admin/parameters` without a redeploy, the way
   * `ProjectLimits` is: a ceiling that can only be changed by shipping is a
   * ceiling nobody adjusts during the incident it is causing.
   *
   * ⚠️ Both keys are OPTIONAL, for the reason `ProjectLimits` writes down at
   * length: `ParameterProvider` returns a version saved under an older schema
   * hash as-is, so a key added later comes back `undefined` from an override an
   * admin already set - and a required key would then be `undefined` with the
   * type claiming otherwise.
   */
  public readonly limits = $parameter({
    name: "lore.deploy.limits",
    description:
      "How many deploys may run at once per replica, and how long one may take.",
    schema: z.object({
      concurrency: z
        .integer()
        .min(1)
        .max(20)
        .meta({ title: "Deployments at once" })
        .optional(),
      // Capped at MAX_TIMEOUT_MS; see DeployJobs.RUN_TIMEOUT_MS.
      timeoutMs: z
        .integer()
        .min(30_000)
        .max(DeployLimits.MAX_TIMEOUT_MS)
        .meta({ title: "Longest deployment", $control: { unit: "ms" } })
        .optional(),
    }),
    default: {
      concurrency: DeployLimits.DEFAULT_CONCURRENCY,
      timeoutMs: DeployLimits.DEFAULT_TIMEOUT_MS,
    },
  });

  public async concurrency(): Promise<number> {
    return (
      (await this.limits.get()).concurrency ?? DeployLimits.DEFAULT_CONCURRENCY
    );
  }

  /**
   * The deploy timer, never past {@link MAX_TIMEOUT_MS}.
   *
   * ⚠️ Clamped here as well as in the schema: `ParameterProvider` hands back a
   * version saved under an older schema as-is, so an override saved under a
   * wider ceiling still gets clamped here.
   */
  public async timeoutMs(): Promise<number> {
    return Math.min(
      (await this.limits.get()).timeoutMs ?? DeployLimits.DEFAULT_TIMEOUT_MS,
      DeployLimits.MAX_TIMEOUT_MS,
    );
  }
}
