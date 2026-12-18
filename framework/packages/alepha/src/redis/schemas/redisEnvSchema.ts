import { type Infer, z } from "alepha";

export const redisEnvSchema = z.object({
  REDIS_URL: z.text({
    description:
      "Redis connection URL. Setting it turns Redis on for cache, queue, topic, lock and actors.",
  }),
});

declare module "alepha" {
  interface Env extends Partial<Infer<typeof redisEnvSchema>> {}
}
