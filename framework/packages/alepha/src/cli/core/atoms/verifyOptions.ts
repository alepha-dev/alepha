import { $atom, type Infer, z } from "alepha";

import { verifyPhaseSchema } from "../schemas/verifyReportSchema.ts";

const verifyTaskSchema = z.union([
  z.string().min(1),
  z.object({
    name: z.string().min(1),
    run: z.string().min(1),
    /**
     * What `alepha verify --report` files the step's duration under. Absent,
     * it is read from the command, then from the name, and a step that fits
     * no phase keeps its own name.
     */
    phase: verifyPhaseSchema.optional(),
  }),
]);

/**
 * Options for `alepha verify`, set from the `verify` key of `alepha.config.ts`.
 *
 * When omitted, `alepha verify` runs its built-in sequence:
 * clean, lint, check, typecheck, test, db migrations check, build, e2e, clean.
 * In Lore CI, it fails right after lint when lint rewrote a tracked file.
 * At the root of a workspace, lint, check and test run once and the other
 * steps in each app.
 */
export const verifyOptions = $atom({
  name: "alepha.cli.verify.options",
  description: "Verification steps run by alepha verify",
  schema: z.object({
    /**
     * Extra tasks to run before the built-in verification steps.
     */
    before: z.array(verifyTaskSchema).optional(),

    /**
     * Extra tasks to run after the built-in verification steps (e.g. a smoke test).
     */
    after: z.array(verifyTaskSchema).optional(),

    /**
     * Replace the built-in verification sequence completely with a custom list
     * of tasks. When set, `before`, `after` and per-step booleans are ignored.
     */
    steps: z.array(verifyTaskSchema).optional(),

    /**
     * Turn individual built-in steps off (all default to true).
     */
    clean: z.boolean().optional(),
    lint: z.boolean().optional(),
    check: z.boolean().optional(),
    typecheck: z.boolean().optional(),
    test: z.boolean().optional(),
    migrations: z.boolean().optional(),
    build: z.boolean().optional(),
    e2e: z.boolean().optional(),
  }),
  default: {},
  serverOnly: true,
});

export type VerifyTask = Infer<typeof verifyTaskSchema>;
export type VerifyOptions = Infer<typeof verifyOptions.schema>;
