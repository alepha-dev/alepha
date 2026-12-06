import { Alepha } from "alepha";
import { describe, expect, it } from "vitest";

import { sigilEnv } from "../sigilEnv.ts";

describe("sigilEnv", () => {
  it("reads the key and the sink, with no config", () => {
    const alepha = Alepha.create({
      env: {
        SIGIL_KEY: "sg_demo_secret",
        SIGIL_SINK: "https://lore.example.com",
      },
    });

    const env = alepha.parseEnv(sigilEnv);

    expect(env.SIGIL_KEY).toBe("sg_demo_secret");
    expect(env.SIGIL_SINK).toBe("https://lore.example.com");
    expect(env.SIGIL_CONFIG).toBeUndefined();
  });

  it("treats an absent key as a mode, not a misconfiguration", () => {
    // The headless case: an app that must not phone home still boots, and
    // still captures. Throwing here would make "report nothing" impossible to
    // express without deleting the module.
    const alepha = Alepha.create({ env: {} });

    const env = alepha.parseEnv(sigilEnv);

    expect(env.SIGIL_KEY).toBe("");
    expect(env.SIGIL_SALT).toBe("");
  });

  /**
   * No default sink (#Q4778): an app that names none reports nowhere,
   * whatever key it holds.
   */
  it("has no default sink", () => {
    const alepha = Alepha.create({ env: {} });

    const env = alepha.parseEnv(sigilEnv);

    expect(env.SIGIL_SINK).toBe("");
  });

  it("names the sink with one flat variable", () => {
    const alepha = Alepha.create({
      env: { SIGIL_SINK: "https://lore.internal.example.com" },
    });

    const env = alepha.parseEnv(sigilEnv);

    expect(env.SIGIL_SINK).toBe("https://lore.internal.example.com");
  });

  it("defaults every switch from an empty config", () => {
    // `{}` has to be a legal config: it is what an app writes when it wants
    // the defaults but the deploy platform insists on a value.
    const alepha = Alepha.create({ env: { SIGIL_CONFIG: "{}" } });

    const env = alepha.parseEnv(sigilEnv);

    expect(env.SIGIL_CONFIG?.analytics).toBe(true);
    expect(env.SIGIL_CONFIG?.blights).toBe(true);
    expect(env.SIGIL_CONFIG?.vitals).toBe(true);
    expect(env.SIGIL_CONFIG?.feedback).toBe(true);
    expect(env.SIGIL_CONFIG?.feedbackButton).toBe("bottom-right");
    expect(env.SIGIL_CONFIG?.feedbackButtonShape).toBe("circle");
    expect(env.SIGIL_CONFIG?.feedbackButtonTheme).toBe("indigo");
    expect(env.SIGIL_CONFIG?.feedbackButtonExcludedPaths).toEqual([]);
  });

  it("reads the feedback button's shape and theme", () => {
    const alepha = Alepha.create({
      env: {
        SIGIL_CONFIG:
          '{"feedbackButtonShape":"pill","feedbackButtonTheme":"red"}',
      },
    });

    const env = alepha.parseEnv(sigilEnv);

    expect(env.SIGIL_CONFIG?.feedbackButtonShape).toBe("pill");
    expect(env.SIGIL_CONFIG?.feedbackButtonTheme).toBe("red");
  });

  it("refuses a theme that is not one of the presets", () => {
    // A free colour would have to be written into a stylesheet on someone
    // else's page. The app says so at boot instead.
    const alepha = Alepha.create({
      env: { SIGIL_CONFIG: '{"feedbackButtonTheme":"#ff0000"}' },
    });

    expect(() => alepha.parseEnv(sigilEnv)).toThrow();
  });

  it("reads the switches an operator actually turns off", () => {
    const alepha = Alepha.create({
      env: {
        SIGIL_CONFIG: '{"vitals":false,"feedbackButton":"hidden"}',
      },
    });

    const env = alepha.parseEnv(sigilEnv);

    expect(env.SIGIL_CONFIG?.vitals).toBe(false);
    expect(env.SIGIL_CONFIG?.feedbackButton).toBe("hidden");
    expect(env.SIGIL_CONFIG?.analytics).toBe(true);
  });
});
