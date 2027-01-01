import { BadRequestError } from "alepha/server";

import type { CiPipelineJob } from "../schemas/ciPipelineJobSchema.ts";
import type { CiPipelineTriggers } from "../schemas/ciPipelineTriggersSchema.ts";

/**
 * Validates DB-defined Lore CI pipelines (#E231, #Q5506): hard caps, DAG
 * acyclicity and `needs` references, POSIX/reserved env and secret names,
 * relative path traversal guards, service specs, and `dispatch` inputs.
 */
export class CiPipelineValidator {
  public static readonly MAX_PIPELINES_PER_REPO = 25;
  public static readonly MAX_JOBS_PER_PIPELINE = 20;
  public static readonly MAX_STEPS_PER_JOB = 30;
  public static readonly MAX_CACHE_PATHS = 20;
  public static readonly MAX_SERVICES = 8;

  public static readonly JOB_KEY_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
  public static readonly POSIX_ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
  public static readonly SERVICE_NAME_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;
  public static readonly OCI_IMAGE_PATTERN =
    /^(?:(?:localhost(?::\d{1,5})?|(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\.)+[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?(?::\d{1,5})?|[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?:\d{1,5})\/)?[a-z0-9]+(?:(?:[._]|__|[-]+)[a-z0-9]+)*(?:\/[a-z0-9]+(?:(?:[._]|__|[-]+)[a-z0-9]+)*)*(?::[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})?(?:@[a-z0-9]+(?:[+._-][a-z0-9]+)*:[0-9a-fA-F]{32,128})?$/;

  public static isValidImageRef(value: string): boolean {
    if (!value || value.length > 255 || value.includes("..")) return false;
    return CiPipelineValidator.OCI_IMAGE_PATTERN.test(value);
  }

  protected static readonly RESERVED_ENV_EXACT = new Set([
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "LD_PRELOAD",
    "LD_LIBRARY_PATH",
  ]);
  protected static readonly RESERVED_ENV_PREFIXES = [
    "DYLD_",
    "GIT_CONFIG_",
    "BAY_",
  ];

  public static isReservedEnvName(name: string): boolean {
    return (
      CiPipelineValidator.RESERVED_ENV_EXACT.has(name) ||
      CiPipelineValidator.RESERVED_ENV_PREFIXES.some((prefix) =>
        name.startsWith(prefix),
      )
    );
  }

  public static isValidRelativePath(value: string): boolean {
    if (!value || value.length > 256) return false;
    if (value.includes("\0") || value.includes("\\")) return false;
    if (value.startsWith("/")) return false;
    const segments = value.split("/");
    return !segments.some((seg) => seg === "" || seg === "." || seg === "..");
  }

  public validateSecretName(name: string): void {
    if (!CiPipelineValidator.POSIX_ENV_NAME.test(name)) {
      throw new BadRequestError(
        `CI secret name "${name}" is not a valid POSIX environment variable name`,
      );
    }
    if (CiPipelineValidator.isReservedEnvName(name)) {
      throw new BadRequestError(
        `CI secret name "${name}" is reserved and cannot be used`,
      );
    }
  }

  public validatePipeline(input: {
    name: string;
    triggers: CiPipelineTriggers;
    jobs: Record<string, CiPipelineJob>;
  }): void {
    if (!input.name.trim()) {
      throw new BadRequestError("Pipeline name cannot be empty");
    }
    this.validateTriggers(input.triggers);
    this.validateJobs(input.jobs);
  }

  protected validateTriggers(triggers: CiPipelineTriggers): void {
    const hasAny = Boolean(
      triggers.pull_request ||
      triggers.push ||
      triggers.tag ||
      triggers.schedule ||
      triggers.dispatch,
    );
    if (!hasAny) {
      throw new BadRequestError(
        "Pipeline must declare at least one trigger (pull_request, push, tag, schedule, or dispatch)",
      );
    }
    if (triggers.dispatch?.inputs) {
      for (const [key, def] of Object.entries(triggers.dispatch.inputs)) {
        if (def.type === "choice") {
          if (!def.options || def.options.length === 0) {
            throw new BadRequestError(
              `Dispatch input "${key}" of type "choice" must provide non-empty options`,
            );
          }
          if (
            def.default !== undefined &&
            typeof def.default === "string" &&
            !def.options.includes(def.default)
          ) {
            throw new BadRequestError(
              `Dispatch input "${key}" default "${def.default}" is not in options`,
            );
          }
        }
        if (
          def.type === "boolean" &&
          def.default !== undefined &&
          typeof def.default !== "boolean"
        ) {
          throw new BadRequestError(
            `Dispatch input "${key}" of type "boolean" must have a boolean default`,
          );
        }
      }
    }
  }

  protected validateJobs(jobs: Record<string, CiPipelineJob>): void {
    const keys = Object.keys(jobs);
    if (keys.length === 0) {
      throw new BadRequestError("Pipeline must define at least one job");
    }
    if (keys.length > CiPipelineValidator.MAX_JOBS_PER_PIPELINE) {
      throw new BadRequestError(
        `Pipeline exceeds maximum of ${CiPipelineValidator.MAX_JOBS_PER_PIPELINE} jobs`,
      );
    }
    const keySet = new Set(keys);
    for (const key of keys) {
      if (!CiPipelineValidator.JOB_KEY_PATTERN.test(key)) {
        throw new BadRequestError(
          `Job key "${key}" must match ${CiPipelineValidator.JOB_KEY_PATTERN.source}`,
        );
      }
      const job = jobs[key]!;
      this.validateJob(key, job, keySet);
    }
    this.assertAcyclic(jobs);
  }

  protected validateJob(
    key: string,
    job: CiPipelineJob,
    allKeys: Set<string>,
  ): void {
    if (
      job.steps.length === 0 ||
      job.steps.length > CiPipelineValidator.MAX_STEPS_PER_JOB
    ) {
      throw new BadRequestError(
        `Job "${key}" must have between 1 and ${CiPipelineValidator.MAX_STEPS_PER_JOB} steps`,
      );
    }
    for (const dep of job.needs ?? []) {
      if (dep === key) {
        throw new BadRequestError(`Job "${key}" cannot depend on itself`);
      }
      if (!allKeys.has(dep)) {
        throw new BadRequestError(
          `Job "${key}" depends on unknown job "${dep}"`,
        );
      }
    }
    if (job.exclusive && !job.machine) {
      throw new BadRequestError(
        `Job "${key}" is exclusive and names no machine: an exclusive job takes every write slot of one machine, so set "machine" to that machine's slug`,
      );
    }
    this.validateEnv(job.env, `jobs.${key}.env`);
    for (const secretName of job.secrets ?? []) {
      this.validateSecretName(secretName);
    }
    if (job.cache) {
      if (job.cache.length > CiPipelineValidator.MAX_CACHE_PATHS) {
        throw new BadRequestError(
          `Job "${key}" exceeds maximum of ${CiPipelineValidator.MAX_CACHE_PATHS} cache paths`,
        );
      }
      for (const path of job.cache) {
        if (!CiPipelineValidator.isValidRelativePath(path)) {
          throw new BadRequestError(
            `Job "${key}" cache path "${path}" must be a relative workspace path without ".." or leading "/"`,
          );
        }
      }
    }
    if (job.services) {
      const svcEntries = Object.entries(job.services);
      if (svcEntries.length > CiPipelineValidator.MAX_SERVICES) {
        throw new BadRequestError(
          `Job "${key}" exceeds maximum of ${CiPipelineValidator.MAX_SERVICES} services`,
        );
      }
      for (const [svcName, svc] of svcEntries) {
        if (!CiPipelineValidator.SERVICE_NAME_PATTERN.test(svcName)) {
          throw new BadRequestError(
            `Job "${key}" service name "${svcName}" is invalid`,
          );
        }
        if (!CiPipelineValidator.isValidImageRef(svc.image)) {
          throw new BadRequestError(
            `Job "${key}" service "${svcName}" image "${svc.image}" is invalid`,
          );
        }
        this.validateEnv(svc.env, `jobs.${key}.services.${svcName}.env`);
      }
    }
    for (let i = 0; i < job.steps.length; i++) {
      const step = job.steps[i]!;
      if (!step.name.trim() || /[\r\n\0]/.test(step.name)) {
        throw new BadRequestError(
          `Job "${key}" step #${i + 1} has an invalid name`,
        );
      }
      if (!step.run.trim() || step.run.includes("\0")) {
        throw new BadRequestError(
          `Job "${key}" step "${step.name}" has an empty or invalid run script`,
        );
      }
      if (
        step.workingDirectory !== undefined &&
        !CiPipelineValidator.isValidRelativePath(step.workingDirectory)
      ) {
        throw new BadRequestError(
          `Job "${key}" step "${step.name}" workingDirectory "${step.workingDirectory}" must be a relative workspace path`,
        );
      }
      this.validateEnv(step.env, `jobs.${key}.steps[${i}].env`);
    }
  }

  protected validateEnv(
    env: Record<string, string> | undefined,
    label: string,
  ): void {
    if (!env) return;
    for (const [k, v] of Object.entries(env)) {
      if (!CiPipelineValidator.POSIX_ENV_NAME.test(k)) {
        throw new BadRequestError(
          `${label}.${k} is not a valid POSIX environment variable name`,
        );
      }
      if (CiPipelineValidator.isReservedEnvName(k)) {
        throw new BadRequestError(
          `${label}.${k} is a reserved environment variable name`,
        );
      }
      if (v.includes("\0")) {
        throw new BadRequestError(`${label}.${k} contains a NUL byte`);
      }
    }
  }

  protected assertAcyclic(jobs: Record<string, CiPipelineJob>): void {
    const state = new Map<string, 0 | 1 | 2>();
    const visit = (key: string, stack: string[]) => {
      const s = state.get(key) ?? 0;
      if (s === 2) return;
      if (s === 1) {
        const cycle = [...stack.slice(stack.indexOf(key)), key].join(" -> ");
        throw new BadRequestError(
          `Pipeline job DAG contains a cycle: ${cycle}`,
        );
      }
      state.set(key, 1);
      stack.push(key);
      for (const dep of jobs[key]?.needs ?? []) {
        visit(dep, stack);
      }
      stack.pop();
      state.set(key, 2);
    };
    for (const key of Object.keys(jobs)) {
      visit(key, []);
    }
  }
}
