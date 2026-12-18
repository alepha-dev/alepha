import { $atom, type Infer, z } from "alepha";

/**
 * MQTT topic configuration atom.
 */
export const mqttTopicOptions = $atom({
  name: "alepha.topic.mqtt.options",
  schema: z.object({
    prefix: z.text({
      default: "",
      description:
        "Joined with `/` in front of every topic name. Empty by default: on MQTT the topic name is the contract with devices and other systems.",
    }),
    replyTopic: z
      .text({
        description:
          "This instance's reply topic for `request()`, used verbatim (never prefixed). Default: `<alepha.name>/reply/<instance id>`. The broker ACL must let responders publish there.",
      })
      .optional(),
  }),
  default: {
    prefix: "",
  },
  serverOnly: true,
});

export type MqttTopicOptions = Infer<typeof mqttTopicOptions.schema>;

declare module "alepha" {
  interface State {
    [mqttTopicOptions.key]: MqttTopicOptions;
  }
}
