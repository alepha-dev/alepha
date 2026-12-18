import { type Infer, z } from "alepha";

export const mqttEnvSchema = z.object({
  MQTT_URL: z
    .text({
      description:
        "MQTT broker URL (`mqtt://`, `mqtts://`, `ws://`, `wss://`). Set, it selects the mqtt.js client; unset, the in-process memory broker.",
    })
    .optional(),
});

declare module "alepha" {
  interface Env extends Partial<Infer<typeof mqttEnvSchema>> {}
}
