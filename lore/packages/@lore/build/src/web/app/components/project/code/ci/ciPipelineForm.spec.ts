import { describe, it } from "vitest";

import {
  type CiPipelineDefinition,
  formatEnvLines,
  fromCiPipelineForm,
  parseEnvLines,
  toCiPipelineForm,
} from "./ciPipelineForm.ts";
import type { CiPipelineForm } from "./ciPipelineFormSchema.ts";

const messages = {
  duplicateJob: (key: string) => `duplicate job ${key}`,
  duplicateService: (name: string) => `duplicate service ${name}`,
  envLine: (line: string) => `bad line ${line}`,
  noTrigger: () => "no trigger",
  scheduleCron: () => "not five fields",
  unknownNeed: (key: string) => `no job ${key}`,
  exclusiveMachine: () => "needs a machine",
  duplicateInput: (name: string) => `duplicate input ${name}`,
  inputOptions: () => "no option",
  inputDefault: () => "default not an option",
};

const full: Required<CiPipelineDefinition> = {
  slug: "verify",
  name: "Verify",
  enabled: false,
  triggers: {
    pull_request: {},
    push: { branches: ["main"], paths: ["src/**"] },
    tag: { tags: ["v*"] },
    dispatch: {
      inputs: {
        target: { type: "string", required: true, description: "Where" },
        mode: { type: "choice", default: "dry", options: ["dry", "real"] },
        force: { type: "boolean", default: false },
      },
    },
  },
  jobs: {
    build: {
      name: "Build",
      cache: ["node_modules"],
      secrets: ["NPM_TOKEN"],
      timeoutMinutes: 20,
      machine: "builder",
      docker: true,
      exclusive: true,
      env: { NODE_ENV: "test", KEY: "line one\nline two" },
      steps: [
        {
          name: "Build",
          run: "yarn build\nyarn pack",
          workingDirectory: "web",
          timeoutMinutes: 5,
          env: { CI: "a=b" },
        },
      ],
      services: {
        db: {
          image: "postgres:17",
          ports: [5432, 5433],
          env: { POSTGRES_PASSWORD: '"quoted"' },
        },
      },
    },
    test: { needs: ["build"], steps: [{ name: "Test", run: "yarn test" }] },
  },
};

describe("ciPipelineForm (#Q6129)", () => {
  it("gives back every field of a pipeline saved untouched", ({ expect }) => {
    expect(fromCiPipelineForm(toCiPipelineForm(full), messages)).toEqual(full);
  });

  it("leaves out what was emptied and the triggers switched off", ({
    expect,
  }) => {
    const form = toCiPipelineForm(full);
    const saved = fromCiPipelineForm(
      {
        ...form,
        pullRequest: false,
        pushBranches: [],
        pushPaths: [],
        tag: false,
        dispatch: false,
        jobs: [{ ...form.jobs[1]!, name: "  ", needs: [], services: [] }],
      },
      messages,
    );
    expect(saved.triggers).toEqual({ push: {} });
    expect(saved.jobs).toEqual({
      test: { steps: [{ name: "Test", run: "yarn test" }] },
    });
  });

  it("keeps a schedule and its skip, its fields one space apart (#Q6613)", ({
    expect,
  }) => {
    const definition = {
      ...full,
      triggers: { schedule: { cron: "0 3 * * *", skipUnchanged: true } },
    };
    const form = toCiPipelineForm(definition);
    expect(fromCiPipelineForm(form, messages).triggers).toEqual(
      definition.triggers,
    );
    const save = (change: Partial<CiPipelineForm>) =>
      fromCiPipelineForm({ ...form, ...change }, messages).triggers;
    expect(
      save({ scheduleCron: " 30  2 * * 1 ", scheduleSkipUnchanged: false }),
    ).toEqual({ schedule: { cron: "30 2 * * 1" } });
    expect(() => save({ scheduleCron: "every night" })).toThrow(
      "not five fields",
    );
    // Switched off, whatever its field still holds.
    expect(save({ schedule: false, scheduleCron: "", dispatch: true })).toEqual(
      { dispatch: {} },
    );
  });

  it("offers main and v* to a trigger turned on, and keeps an empty list", ({
    expect,
  }) => {
    const triggers = (it: CiPipelineDefinition["triggers"]) => {
      const form = toCiPipelineForm({ ...full, triggers: it });
      return [form.pushBranches, form.tagPatterns];
    };
    expect(triggers({ dispatch: {} })).toEqual([["main"], ["v*"]]);
    expect(triggers({ push: {}, tag: {} })).toEqual([[], []]);
  });

  it("refuses what no field can tell alone, under the field at fault", ({
    expect,
  }) => {
    const refused = (change: (form: CiPipelineForm) => void) => {
      const form = toCiPipelineForm(full);
      change(form);
      try {
        fromCiPipelineForm(form, messages);
      } catch (thrown) {
        const { path, message } = (thrown as { data: Record<string, string> })
          .data;
        return [path, message];
      }
      return undefined;
    };
    expect(
      refused((form) => {
        form.jobs[1]!.key = "build";
      }),
    ).toEqual(["/jobs/1/key", "duplicate job build"]);
    expect(
      refused((form) => {
        form.jobs[1]!.needs = ["gone"];
      }),
    ).toEqual(["/jobs/1/needs", "no job gone"]);
    expect(
      refused((form) => {
        form.push = form.tag = form.pullRequest = form.dispatch = false;
      }),
    ).toEqual(["/push", "no trigger"]);
    expect(
      refused((form) => {
        form.dispatchInputs[1]!.name = "target";
      }),
    ).toEqual(["/dispatchInputs/1/name", "duplicate input target"]);
    expect(
      refused((form) => {
        form.dispatchInputs[1]!.options = [];
      }),
    ).toEqual(["/dispatchInputs/1/options", "no option"]);
    expect(
      refused((form) => {
        form.dispatchInputs[1]!.default = "other";
      }),
    ).toEqual(["/dispatchInputs/1/default", "default not an option"]);
  });

  it("reads environment lines, and refuses one that sets nothing", ({
    expect,
  }) => {
    const read = (text: string) =>
      parseEnvLines(text, "/jobs/0/env", messages.envLine);
    expect(read("A=1\n\n B = two words \nEMPTY=")).toEqual({
      A: "1",
      B: "two words",
      EMPTY: "",
    });
    expect(read("constructor=1")).toEqual({ constructor: "1" });
    expect(read("  \n")).toBeUndefined();
    expect(formatEnvLines({})).toBeUndefined();
    for (const line of ["novalue", "=x", 'A="open', "A=1\nA=2"]) {
      expect(() => read(line)).toThrow(/bad line/);
    }
  });
});
