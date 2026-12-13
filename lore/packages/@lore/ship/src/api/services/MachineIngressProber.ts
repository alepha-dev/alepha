import { FrontDoorProber, type FrontDoorReach } from "./FrontDoorProber.ts";

/**
 * Lore's request through a machine's tunnel (#Q4952): {@link FrontDoorProber}
 * for a Bay on Bun, whose proxy marks every answer with `bay-ingress: 1`.
 *
 * The mark proves the request reached this Bay; it is on Bay's own "no app
 * registered for host" 404 too, which proves nothing about the app, so that
 * one answer is read as not reached.
 */
export class MachineIngressProber extends FrontDoorProber {
  static readonly INGRESS_HEADER = "bay-ingress";
  static readonly NO_APP = "no app registered for host";

  protected override async once(url: string): Promise<FrontDoorReach> {
    try {
      const response = await globalThis.fetch(url, {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(FrontDoorProber.TIMEOUT_MS),
      });
      const marked =
        response.headers.get(MachineIngressProber.INGRESS_HEADER) === "1";
      if (marked && response.status === 404) {
        const text = await response.text();
        return {
          status: 404,
          viaBay: !text.startsWith(MachineIngressProber.NO_APP),
        };
      }
      await response.body?.cancel();
      return { status: response.status, viaBay: marked };
    } catch {
      return { status: 0, viaBay: false };
    }
  }
}
