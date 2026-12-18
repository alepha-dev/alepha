import { type Infer, z } from "alepha";

export const CODE_DIFF_SIDES = ["old", "new"] as const;

export const codeDiffSideSchema = z.enum(CODE_DIFF_SIDES);

export type CodeDiffSide = Infer<typeof codeDiffSideSchema>;
