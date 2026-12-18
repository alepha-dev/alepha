import { z } from "alepha";

/**
 * WebSocket message distribution event
 */
export const webSocketMessageSchema = {
  payload: z.object({
    /**
     * Channel path (e.g., "/ws/chat")
     */
    channelPath: z.text(),

    /**
     * Target room ID(s)
     */
    roomIds: z.array(z.text()).optional(),

    /**
     * Target user ID(s)
     */
    userIds: z.array(z.text()).optional(),

    /**
     * Target connection ID(s)
     */
    connectionIds: z.array(z.text()).optional(),

    /**
     * Exclude connection ID(s) from receiving the message
     */
    exceptConnectionIds: z.array(z.text()).optional(),

    /**
     * Exclude user ID(s) from receiving the message
     */
    exceptUserIds: z.array(z.text()).optional(),

    /**
     * The message payload to send
     */
    message: z.any(),
  }),
};
