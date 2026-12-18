import { $atom, type Infer, z } from "alepha";

const inspectorReferenceSchema = z.object({
  surface: z.enum(["chat", "agents"]),
  projectId: z.number(),
  projectSlug: z.string(),
  kind: z.string(),
  id: z.string(),
  href: z.string(),
  label: z.string(),
});

export type InspectorReference = Infer<typeof inspectorReferenceSchema>;

/**
 * The `#Q`, `#F` or `#E` item currently open read-only inside the Chat or
 * Agents inspector pane (#Q5583). Coordinated with `sidePanelAtom`
 * (`panel: "reference"`): opening `JobSidePanel` or the floating agent closes
 * this view, and opening a reference here closes those panels.
 */
export const inspectorReferenceAtom = $atom({
  name: "lore.shell.inspectorReference",
  schema: inspectorReferenceSchema.optional(),
  default: undefined,
});
