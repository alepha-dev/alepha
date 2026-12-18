import { type Infer, z } from "alepha";

export const CODE_MERGE_STRATEGIES = ["ff", "squash"] as const;

export const codeMergeStrategySchema = z.enum(CODE_MERGE_STRATEGIES);

export type CodeMergeStrategy = Infer<typeof codeMergeStrategySchema>;
