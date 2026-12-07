/**
 * What the server does with a frame a member's tab sends on the live feed
 * (#Q4759), by its `kind`: each package registers its own at boot (chat's
 * "is typing"). A kind nobody registered is dropped.
 */
export class MemberFeedHandlers {
  protected readonly handlers = new Map<
    string,
    (userId: string, data: Record<string, unknown>) => Promise<void>
  >();

  public register(
    kind: string,
    handler: (userId: string, data: Record<string, unknown>) => Promise<void>,
  ): void {
    this.handlers.set(kind, handler);
  }

  public async handle(
    userId: string,
    kind: string,
    data: Record<string, unknown>,
  ): Promise<void> {
    await this.handlers.get(kind)?.(userId, data);
  }
}
