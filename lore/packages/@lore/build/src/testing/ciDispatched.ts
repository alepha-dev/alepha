import { type Alepha, AlephaError } from "alepha";
import { JobService } from "alepha/api/jobs";
import { DateTimeProvider } from "alepha/datetime";

/**
 * Waits for the CI jobs a push enqueued to be handed to their machines: a
 * push leaves that to the `ci.dispatch` job (#Q6696). Returns once none is
 * waiting or running.
 */
export const ciDispatched = async (alepha: Alepha): Promise<void> => {
  const jobs = alepha.inject(JobService);
  const dt = alepha.inject(DateTimeProvider);
  for (let i = 0; i < 500; i++) {
    const open = await jobs.getExecutions("ci.dispatch", {
      status: ["pending", "running", "scheduled"],
    });
    if (open.content.length === 0) return;
    await dt.wait([20, "milliseconds"]);
  }
  throw new AlephaError("The CI dispatch job did not finish within 10 s");
};
