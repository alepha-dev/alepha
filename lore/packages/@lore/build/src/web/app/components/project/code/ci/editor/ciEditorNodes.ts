import type { CiJobForm, CiStepForm } from "../ciPipelineFormSchema.ts";

/**
 * What the editor's outline lists and its pane shows (#Q6208).
 */
export type CiEditorNode =
  | { kind: "triggers" }
  | { kind: "job"; job: number }
  | { kind: "step"; job: number; step: number };

export const ciEditorNodeKey = (node: CiEditorNode): string =>
  node.kind === "triggers"
    ? "triggers"
    : node.kind === "job"
      ? `job-${node.job}`
      : `job-${node.job}-step-${node.step}`;

/**
 * The item that shows the field at `path` (a JSON pointer into the form's
 * values), or nothing for a field of the bar above.
 */
export const ciEditorNodeOf = (path: string): CiEditorNode | undefined => {
  const [root, job, list, step] = path.split("/").slice(1);
  if (root === "jobs") {
    if (job === undefined) return { kind: "job", job: 0 };
    return list === "steps" && step !== undefined
      ? { kind: "step", job: Number(job), step: Number(step) }
      : { kind: "job", job: Number(job) };
  }
  return root === "name" || root === "slug" || root === "enabled"
    ? undefined
    : { kind: "triggers" };
};

export const moved = <T>(list: T[], from: number, to: number): T[] => {
  const next = [...list];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
};

export const inserted = <T>(list: T[], at: number, item: T): T[] => [
  ...list.slice(0, at),
  item,
  ...list.slice(at),
];

const without = (list: CiJobForm[], index: number): CiJobForm[] =>
  list.filter((_, at) => at !== index);

/**
 * The jobs less one, which nothing needs any more.
 */
export const removedJob = (jobs: CiJobForm[], index: number): CiJobForm[] => {
  const key = jobs[index]?.key;
  return without(jobs, index).map((job) =>
    job.needs?.includes(key ?? "")
      ? { ...job, needs: job.needs.filter((it) => it !== key) }
      : job,
  );
};

/**
 * The jobs once `from` was renamed `to`: the ones that needed it still do.
 * Unchanged while another job holds either name, where a need says nothing
 * about which of the two it means.
 */
export const renamedNeeds = (
  jobs: CiJobForm[],
  from: string,
  to: string,
): CiJobForm[] => {
  const holders = (key: string) => jobs.filter((it) => it.key === key).length;
  if (!from || !to || from === to || holders(from) > 0 || holders(to) !== 1) {
    return jobs;
  }
  return jobs.map((job) =>
    job.needs?.includes(from)
      ? { ...job, needs: job.needs.map((it) => (it === from ? to : it)) }
      : job,
  );
};

/**
 * A key no other job has: `build`, `build-2`, `build-3`.
 */
export const freeJobKey = (jobs: CiJobForm[], base: string): string => {
  const taken = new Set(jobs.map((job) => job.key));
  const stem = base.replace(/-\d+$/, "").slice(0, 60) || "job";
  let key = stem;
  for (let n = 2; taken.has(key); n++) key = `${stem}-${n}`;
  return key;
};

/**
 * The jobs `index` may need: every other one, less those that already need it,
 * directly or not, which would close a loop.
 */
export const needableJobs = (jobs: CiJobForm[], index: number): string[] => {
  const self = jobs[index]?.key;
  const needs = new Map(jobs.map((job) => [job.key, job.needs ?? []]));
  const reaches = (key: string, seen: Set<string>): boolean => {
    if (key === self) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return (needs.get(key) ?? []).some((it) => reaches(it, seen));
  };
  return [
    ...new Set(
      jobs
        .map((job) => job.key)
        .filter((key) => key && !reaches(key, new Set())),
    ),
  ];
};

export const newStep = (): CiStepForm => ({ name: "", run: "" });

export const newJob = (jobs: CiJobForm[]): CiJobForm => ({
  key: freeJobKey(jobs, "job"),
  steps: [newStep()],
});
