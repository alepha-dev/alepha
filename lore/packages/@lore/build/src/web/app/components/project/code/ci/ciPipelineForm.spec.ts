import { describe, it } from "vitest";

import {
  type CiPipelineDefinition,
  formatEnvLines,
  fromCiPipelineForm,
  parseEnvLines,
  toCiPipelineForm,
} from "./ciPipelineForm.ts";

const messages = {
  duplicateJob: (key: string) => `duplicate job ${key}`,
  duplicateService: (name: string) => `duplicate service ${name}`,
  envLine: (line: string) => `bad line ${line}`,
};

const full: Required<CiPipelineDefinition> = {
  slug: "verify",
  name: "Verify",
  enabled: false,
  triggers: {
    pull_request: {},
    push: { branches: ["main"], paths: ["src/**"] },
    tag: { tags: ["v*"] },
    dispatch: { inputs: { target: { type: "string", required: true } } },
  },
  jobs: {
    build: {
      name: "Build",
      cache: ["node_modules"],
      secrets: ["NPM_TOKEN"],
      timeoutMinutes: 20,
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
    expect(fromCiPipelineForm(toCiPipelineForm(full), full, messages)).toEqual(
      full,
    );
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
      full,
      messages,
    );
    expect(saved.triggers).toEqual({ push: {} });
    expect(saved.jobs).toEqual({
      test: { steps: [{ name: "Test", run: "yarn test" }] },
    });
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

  it("refuses a second job of the same key under its field", ({ expect }) => {
    const form = toCiPipelineForm(full);
    form.jobs[1]!.key = "build";
    let error: { data?: { path?: string; message?: string } } = {};
    try {
      fromCiPipelineForm(form, full, messages);
    } catch (thrown) {
      error = thrown as typeof error;
    }
    expect(error.data).toMatchObject({
      path: "/jobs/1/key",
      message: "duplicate job build",
    });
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
