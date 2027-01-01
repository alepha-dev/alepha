import { FormValidationError } from "alepha/react/form";

import type { CiPipelineJob } from "../../../../../../api/schemas/ciPipelineJobSchema.ts";
import type { CiPipelineTriggers } from "../../../../../../api/schemas/ciPipelineTriggersSchema.ts";
import type { CiPipelineForm } from "./ciPipelineFormSchema.ts";

/**
 * The parts of a pipeline its editor changes: a stored pipeline and a starter
 * preset both have them.
 */
export interface CiPipelineDefinition {
  slug: string;
  name: string;
  enabled?: boolean;
  triggers: CiPipelineTriggers;
  jobs: Record<string, CiPipelineJob>;
}

/**
 * What a new pipeline starts from: checks a job's branch, or runs by hand.
 */
export const NEW_CI_PIPELINE: CiPipelineDefinition = {
  slug: "verify",
  name: "Verify",
  enabled: true,
  triggers: { pull_request: {}, dispatch: {} },
  jobs: {
    verify: { name: "Verify", steps: [{ name: "Test", run: "yarn test" }] },
  },
};

/**
 * Environment variables as `NAME=value` lines. A value a line cannot hold as
 * it is (a line break, spaces around it, a leading quote) is written quoted,
 * as JSON, and `parseEnvLines` reads it back.
 */
export const formatEnvLines = (
  env: Record<string, string> | undefined,
): string | undefined => {
  const lines = Object.entries(env ?? {}).map(([name, value]) =>
    /[\r\n]|^\s|\s$|^"/.test(value)
      ? `${name}=${JSON.stringify(value)}`
      : `${name}=${value}`,
  );
  return lines.length > 0 ? lines.join("\n") : undefined;
};

/**
 * Reads `formatEnvLines` back. `path` is the field a line that says nothing is
 * refused under.
 */
export const parseEnvLines = (
  text: string | undefined,
  path: string,
  message: (line: string) => string,
): Record<string, string> | undefined => {
  const env: Record<string, string> = {};
  for (const raw of (text ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const at = line.indexOf("=");
    const name = line.slice(0, Math.max(at, 0)).trim();
    const value = line.slice(at + 1).trim();
    if (!name || Object.hasOwn(env, name)) {
      throw new FormValidationError({ message: message(line), path });
    }
    env[name] = value;
    if (value.startsWith('"')) {
      try {
        env[name] = String(JSON.parse(value));
      } catch {
        throw new FormValidationError({ message: message(line), path });
      }
    }
  }
  return Object.keys(env).length > 0 ? env : undefined;
};

/**
 * What turning on a trigger starts from, for a pipeline that does not have it:
 * an empty list would mean every branch, or every tag.
 */
const DEFAULT_PUSH_BRANCH = "main";
const DEFAULT_TAG_PATTERN = "v*";
const DEFAULT_SCHEDULE_CRON = "0 3 * * *";

/**
 * A pipeline, or a preset, as the form's values.
 */
export const toCiPipelineForm = (
  definition: CiPipelineDefinition,
): CiPipelineForm => ({
  name: definition.name,
  slug: definition.slug,
  enabled: definition.enabled ?? true,
  pullRequest: Boolean(definition.triggers.pull_request),
  push: Boolean(definition.triggers.push),
  pushBranches: definition.triggers.push
    ? (definition.triggers.push.branches ?? [])
    : [DEFAULT_PUSH_BRANCH],
  pushPaths: definition.triggers.push?.paths ?? [],
  tag: Boolean(definition.triggers.tag),
  tagPatterns: definition.triggers.tag
    ? (definition.triggers.tag.tags ?? [])
    : [DEFAULT_TAG_PATTERN],
  schedule: Boolean(definition.triggers.schedule),
  scheduleCron: definition.triggers.schedule?.cron ?? DEFAULT_SCHEDULE_CRON,
  scheduleSkipUnchanged: definition.triggers.schedule?.skipUnchanged ?? false,
  dispatch: Boolean(definition.triggers.dispatch),
  dispatchInputs: Object.entries(
    definition.triggers.dispatch?.inputs ?? {},
  ).map(([name, input]) => ({
    ...input,
    name,
    default: input.default === undefined ? undefined : String(input.default),
  })),
  jobs: Object.entries(definition.jobs).map(([key, job]) => ({
    key,
    name: job.name,
    needs: job.needs,
    timeoutMinutes: job.timeoutMinutes,
    secrets: job.secrets,
    cache: job.cache,
    machine: job.machine,
    docker: job.docker,
    exclusive: job.exclusive,
    env: formatEnvLines(job.env),
    steps: job.steps.map((step) => ({
      ...step,
      env: formatEnvLines(step.env),
    })),
    services: Object.entries(job.services ?? {}).map(([name, service]) => ({
      name,
      image: service.image,
      ports: service.ports.map(String),
      env: formatEnvLines(service.env),
    })),
  })),
});

export interface CiPipelineFormMessages {
  duplicateJob: (key: string) => string;
  duplicateService: (name: string) => string;
  envLine: (line: string) => string;
  noTrigger: () => string;
  scheduleCron: () => string;
  unknownNeed: (key: string) => string;
  exclusiveMachine: () => string;
  duplicateInput: (name: string) => string;
  inputOptions: () => string;
  inputDefault: () => string;
}

type CiDispatchInputs = NonNullable<
  NonNullable<CiPipelineTriggers["dispatch"]>["inputs"]
>;

const toDispatchInputs = (
  items: CiPipelineForm["dispatchInputs"],
  messages: CiPipelineFormMessages,
): CiDispatchInputs | undefined => {
  const inputs: CiDispatchInputs = {};
  items.forEach((item, index) => {
    const refuse = (field: string, message: string) => {
      throw new FormValidationError({
        message,
        path: `/dispatchInputs/${index}/${field}`,
      });
    };
    if (Object.hasOwn(inputs, item.name)) {
      refuse("name", messages.duplicateInput(item.name));
    }
    if (item.type === "choice") {
      if (!item.options?.length) refuse("options", messages.inputOptions());
      if (item.default && !item.options?.includes(item.default)) {
        refuse("default", messages.inputDefault());
      }
    }
    inputs[item.name] = {
      type: item.type,
      ...some("required", item.required),
      ...some(
        "default",
        item.type === "boolean" && item.default
          ? item.default === "true"
          : item.default,
      ),
      ...some("description", item.description?.trim()),
      ...some("options", item.options),
    };
  });
  return items.length > 0 ? inputs : undefined;
};

/**
 * The form's values as the API takes them. What the API would refuse about
 * several fields at once is refused here first, under the field at fault.
 */
export const fromCiPipelineForm = (
  values: CiPipelineForm,
  messages: CiPipelineFormMessages,
): Required<CiPipelineDefinition> => {
  if (
    !values.push &&
    !values.tag &&
    !values.pullRequest &&
    !values.schedule &&
    !values.dispatch
  ) {
    throw new FormValidationError({
      message: messages.noTrigger(),
      path: "/push",
    });
  }
  const cron = values.scheduleCron.trim().split(/\s+/);
  if (values.schedule && cron.length !== 5) {
    throw new FormValidationError({
      message: messages.scheduleCron(),
      path: "/scheduleCron",
    });
  }
  const jobs: Record<string, CiPipelineJob> = {};
  values.jobs.forEach((job, index) => {
    const path = `/jobs/${index}`;
    if (Object.hasOwn(jobs, job.key)) {
      throw new FormValidationError({
        message: messages.duplicateJob(job.key),
        path: `${path}/key`,
      });
    }
    const unknown = job.needs?.find(
      (key) => !values.jobs.some((other) => other.key === key),
    );
    if (unknown) {
      throw new FormValidationError({
        message: messages.unknownNeed(unknown),
        path: `${path}/needs`,
      });
    }
    if (job.exclusive && !job.machine) {
      throw new FormValidationError({
        message: messages.exclusiveMachine(),
        path: `${path}/machine`,
      });
    }
    const services: NonNullable<CiPipelineJob["services"]> = {};
    (job.services ?? []).forEach((service, at) => {
      if (Object.hasOwn(services, service.name)) {
        throw new FormValidationError({
          message: messages.duplicateService(service.name),
          path: `${path}/services/${at}/name`,
        });
      }
      services[service.name] = {
        image: service.image.trim(),
        ports: service.ports.map(Number),
        ...some(
          "env",
          parseEnvLines(
            service.env,
            `${path}/services/${at}/env`,
            messages.envLine,
          ),
        ),
      };
    });
    jobs[job.key] = {
      ...some("name", job.name?.trim()),
      ...some("needs", job.needs),
      ...some("timeoutMinutes", job.timeoutMinutes),
      ...some("secrets", job.secrets),
      ...some("cache", job.cache),
      ...some("machine", job.machine),
      ...(job.docker ? { docker: true } : {}),
      ...(job.exclusive ? { exclusive: true } : {}),
      ...some("env", parseEnvLines(job.env, `${path}/env`, messages.envLine)),
      ...(Object.keys(services).length > 0 ? { services } : {}),
      steps: job.steps.map((step, at) => ({
        name: step.name.trim(),
        run: step.run,
        ...some("workingDirectory", step.workingDirectory?.trim()),
        ...some("timeoutMinutes", step.timeoutMinutes),
        ...some(
          "env",
          parseEnvLines(step.env, `${path}/steps/${at}/env`, messages.envLine),
        ),
      })),
    };
  });
  return {
    slug: values.slug,
    name: values.name.trim(),
    enabled: values.enabled,
    triggers: {
      ...(values.pullRequest ? { pull_request: {} } : {}),
      ...(values.push
        ? {
            push: {
              ...some("branches", values.pushBranches),
              ...some("paths", values.pushPaths),
            },
          }
        : {}),
      ...(values.tag ? { tag: some("tags", values.tagPatterns) } : {}),
      ...(values.schedule
        ? {
            schedule: {
              cron: cron.join(" "),
              ...(values.scheduleSkipUnchanged ? { skipUnchanged: true } : {}),
            },
          }
        : {}),
      ...(values.dispatch
        ? {
            dispatch: some(
              "inputs",
              toDispatchInputs(values.dispatchInputs, messages),
            ),
          }
        : {}),
    },
    jobs,
  };
};

/**
 * `{ [key]: value }`, or nothing for a value left empty.
 */
const some = <K extends string, V>(
  key: K,
  value: V | undefined,
): { [key in K]?: V } =>
  value === undefined ||
  value === null ||
  value === "" ||
  (Array.isArray(value) && value.length === 0)
    ? {}
    : ({ [key]: value } as { [key in K]?: V });
