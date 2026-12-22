import { $atom, z } from "alepha";

/**
 * How this reader lays the Files page out (#E257): the tree's width, and
 * whether the tree and the details beside a file are shown. A cookie, so the
 * page is drawn that way from its first server paint. About the person, not
 * about one project.
 */
export const codeFilesAtom = $atom({
  name: "lor.code.files",
  schema: z.object({
    /**
     * In pixels. Absent means the default width.
     */
    width: z.integer().optional(),
    tree: z.boolean(),
    details: z.boolean(),
  }),
  default: { tree: true, details: true },
  persist: "cookie",
});
