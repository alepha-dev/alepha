/**
 * The `kind` chat's frames carry on core's member feed (#Q4759), both ways:
 * the server's `ChatLive` and `ChatTyping`, and the page's `useChatFeed`.
 * The frames themselves are `chatServerFrameSchema` and
 * `chatClientFrameSchema`, unchanged since chat had a socket of its own.
 */
export class ChatFeedKind {
  public static readonly CHAT = "chat";
}
