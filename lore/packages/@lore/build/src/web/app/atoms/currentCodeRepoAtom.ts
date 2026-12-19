import { $atom } from "alepha";

import { codeRepositoryDetailSchema } from "../../../api/schemas/codeRepositoryDetailSchema.ts";

/**
 * The project's repository for the code pages (#Q4133): set by the
 * `projectCode` loader, read by its tabs, cleared on leaving.
 */
export const currentCodeRepoAtom = $atom({
  name: "lor.current.codeRepo",
  schema: codeRepositoryDetailSchema.optional(),
});
