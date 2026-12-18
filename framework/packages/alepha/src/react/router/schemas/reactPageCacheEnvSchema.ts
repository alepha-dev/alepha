import { type Infer, z } from "alepha";

export const reactPageCacheEnvSchema = z.object({
  REACT_PAGE_CACHE: z
    .boolean()
    .describe(
      "Turn the automatic SSR page cache off (false) without a code change, for an incident.",
    )
    .meta({ secret: false })
    .optional(),
});

declare module "alepha" {
  interface Env extends Partial<Infer<typeof reactPageCacheEnvSchema>> {}
}
