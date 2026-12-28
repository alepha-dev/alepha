import { ComposeServiceRules } from "@lore/core/machine";
import { BadRequestError } from "alepha/server";

import type { StackModel } from "../schemas/stackModelSchema.ts";

/**
 * A place a stack can run, and what it accepts.
 */
export interface StackTarget {
  /**
   * Whether the target runs app services (an archive or an image deployed
   * under an app name).
   */
  apps: boolean;
  /**
   * Whether the target runs plain services from their image.
   */
  services: boolean;
  /**
   * Every reason this target refuses the model, each naming the service and
   * what it asked for. Empty when it accepts it.
   */
  refuse(model: StackModel): string[];
}

/**
 * The targets a stack revision is checked against before it is stored.
 *
 * ## Each target declares what it supports, as data
 *
 * Bay runs apps and services. What it refuses of a service's keys is one list
 * both products read (`ComposeServiceRules`); its other refusals are mirrored
 * here, so a file that would fail on the machine fails at upload with the same
 * words.
 * Cloudflare (apps only) and Kubernetes are declared now and dispatched to
 * by nothing yet: they exist so the model is checked against more than one
 * target from the start, and a field the model lacks for them shows up as a
 * missing refusal rather than as a redesign.
 *
 * The key is `hosts.type`, which is how a stack environment's target is
 * known: the type of the host it deploys to.
 */
export class StackTargets {
  public readonly targets: Record<string, StackTarget> = {
    bay: {
      apps: true,
      services: true,
      refuse: (model) => {
        const out: string[] = [];
        const apps = new Set(
          model.services.filter((s) => s.kind === "app").map((s) => s.name),
        );
        for (const s of model.services) {
          const say = (message: string) =>
            out.push(`service ${s.name}: ${message}`);
          for (const reason of s.bayRefusals ?? []) {
            say(reason);
          }
          for (const [key, files] of [
            ["env_file", s.hostEnvFiles],
            ["label_file", s.hostLabelFiles],
          ] as const) {
            for (const file of files ?? []) {
              say(
                file.includes("$")
                  ? `${key} ${file} cannot use a variable: Bay has to see where it points`
                  : `${key} ${file} is outside the bundle: only files the bundle carries can be used`,
              );
            }
          }
          if (s.extendsFile) {
            say(
              "extends.file is not allowed: Bay reads one compose file; extend a service of this one",
            );
          }
          if (s.kind === "service" && !s.image) {
            say("has no image (and is not an x-lore app)");
          }
          for (const m of s.mounts) {
            if (m.kind === "socket") {
              say(
                "mounting the Docker socket is not allowed: it is root on the host",
              );
            } else if (m.kind === "host") {
              say(
                `bind mount ${m.source} is outside the bundle: only files the bundle carries can be used`,
              );
            }
          }
          if (s.kind === "service") {
            for (const dep of s.dependsOn) {
              if (apps.has(dep)) {
                out.push(
                  `service ${s.name} depends on ${dep}, an app service: on Bay services start first and apps after them, so drop that depends_on`,
                );
              }
            }
          }
          if (s.kind === "app" && s.tcp) {
            say(
              "x-lore.tcp is for services Compose runs; an app service is reached over HTTP",
            );
          }
        }
        for (const name of model.volumesWithDriverOpts ?? []) {
          out.push(
            `volume ${name}: driver_opts is not allowed: they are mount options, and a bind through them reaches any host path`,
          );
        }
        for (const name of model.volumesExternal ?? []) {
          out.push(
            `volume ${name}: external is not allowed: Bay names volumes after the stack environment, so staging never reaches production's data`,
          );
        }
        for (const name of model.volumesWithName ?? []) {
          out.push(
            `volume ${name}: name is not allowed: Bay names volumes after the stack environment, so staging never reaches production's data`,
          );
        }
        for (const name of model.networksExternal ?? []) {
          out.push(
            `network ${name}: external is not allowed: Bay names networks after the stack environment, so staging never reaches production's services`,
          );
        }
        for (const name of model.networksWithName ?? []) {
          out.push(
            `network ${name}: name is not allowed: Bay names networks after the stack environment, so staging never reaches production's services`,
          );
        }
        for (const { name, reason } of model.networkRefusals ?? []) {
          out.push(`network ${name}: ${reason}`);
        }
        out.push(
          ...ComposeServiceRules.nestedMounts([
            ...model.services.flatMap((s) =>
              s.mounts
                .filter((m) => m.kind === "bundle")
                .map((m) => ({
                  owner: `service ${s.name}: bind mount`,
                  source: m.source ?? "",
                  outer: true,
                })),
            ),
            ...(model.bundleFiles ?? []).map((f) => ({
              owner: `${f.kind} ${f.name}: file`,
              source: f.source,
              outer: false,
            })),
          ]),
        );
        for (const f of model.hostFiles ?? []) {
          out.push(
            `${f.kind} ${f.name}: file ${f.source} is outside the bundle: only files the bundle carries can be used`,
          );
        }
        if (model.usesInclude) {
          out.push(
            "include is not allowed: Bay reads one compose file, and an include can read another environment's variables",
          );
        }
        return out;
      },
    },
    cloudflare: {
      apps: true,
      services: false,
      refuse: (model) =>
        model.services
          .filter((s) => s.kind === "service")
          .map(
            (s) => `service ${s.name}: Cloudflare runs apps only, not images`,
          ),
    },
    kubernetes: {
      apps: true,
      services: true,
      refuse: (model) => {
        const out: string[] = [];
        for (const s of model.services) {
          if (s.privileged) {
            out.push(
              `service ${s.name}: privileged is not allowed on Kubernetes`,
            );
          }
          if (s.hostNamespaces.includes("network")) {
            out.push(
              `service ${s.name}: network_mode host is not allowed on Kubernetes`,
            );
          }
          for (const m of s.mounts) {
            if (m.kind === "host" || m.kind === "socket") {
              out.push(
                `service ${s.name}: host bind mount ${m.source} is not allowed on Kubernetes`,
              );
            }
          }
        }
        return out;
      },
    },
  };

  /**
   * Refuses the model unless every named target accepts it, listing every
   * reason of every target at once, so one upload fixes them all.
   */
  public assert(model: StackModel, targets: string[]): void {
    const problems: string[] = [];
    for (const name of [...new Set(targets)].sort()) {
      const target = this.targets[name];
      if (!target) {
        problems.push(`${name} hosts cannot run stacks`);
        continue;
      }
      for (const reason of target.refuse(model)) {
        problems.push(targets.length > 1 ? `${name}: ${reason}` : reason);
      }
    }
    if (problems.length > 0) {
      throw new BadRequestError(
        `The compose file cannot run here:\n  ${problems.join("\n  ")}`,
      );
    }
  }
}
