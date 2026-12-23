import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";

import { CloudflareProbeService } from "./CloudflareProbeService.ts";

/**
 * What a token check answers: passed (with the token's expiry when it has
 * one, and the account's name when the account probe ran), failed on a field,
 * or inconclusive when Cloudflare could not be reached.
 */
export type CloudflareTokenCheck =
  | { outcome: "passed"; expiresAt?: string; accountName?: string }
  | { outcome: "failed"; message: string; field: "accountId" | "token" }
  | { outcome: "inconclusive"; message: string };

/**
 * One permission group, and the cheap `GET` that proves a token carries it.
 */
export interface CloudflarePermissionProbe {
  key: string;
  /**
   * Appended to `/accounts/{id}`. Empty for the account probe itself.
   */
  path: string;
  /**
   * What the failure sentence calls this, written the way a person would say
   * it rather than as a route fragment: "Queues", not "QUEUES".
   */
  subject: string;
  /**
   * Cloudflare's own wording for the permission, in the spelling the
   * **dashboard** uses. Its API permission-group names say `Write` where the
   * dashboard says `Edit`; the reader is looking at the dashboard.
   */
  permission: string;
}

/**
 * What Lore does with a Cloudflare token: mask it, and prove it against the
 * account it names. A `cloudflare` account (`CloudflareAccountProvider`)
 * checks its token here; the Go Bay's cloudflare hosts that also did went
 * with #Q4968.
 *
 * ## Cloudflare never names the missing permission, so the probe does
 *
 * A call a token may not make answers `403` with error `10000`,
 * "Authentication error", and that is the same code for every missing
 * permission. There is no endpoint a token can call to read its own policies
 * without "API Tokens: Read", which a deploy token will not carry. So the
 * permission is named by the probe that failed: one cheap `GET` per group,
 * and the failing group is the message.
 *
 * ## Every probe is required
 *
 * The owner's ruling of 2026-09-05. The set is what a Lore deploy needs
 * across the apps Lore may deploy, so a token is either fit or it is not,
 * rather than a capability matrix (an account narrows it to its
 * capabilities, #E206). A read
 * passing does not prove Edit, and nothing can prove Edit short of writing;
 * the message says "Edit" and the guide names the template.
 *
 * ⚠️ {@link PERMISSION_PROBES} is a **contract** with #1517, with the guide
 * (`docs/6-ship/7-cloudflare-token.md`), and with
 * `schemas/cloudflareTokenTemplate.ts` - the list that pre-fills the
 * dashboard form a person mints the token on. When #1517 learns what a Lore
 * deploy really calls, this table, that module, the spec that pins them and
 * that page all change together. `yarn check:docs` cannot see any of that
 * drift; `test/cloudflare-token-template.spec.ts` sees the code half of it.
 *
 * ⚠️ **The token is an argument, never an environment variable.** It lives
 * as a sealed column, is opened at the moment of use and passed in. There is
 * no `CLOUDFLARE_API_TOKEN` and no import from `alepha/cli/infra-lib`;
 * see `CloudflareProbeService` for why that client in particular cannot be
 * the one.
 */
export class HostCloudflareService {
  /**
   * How much of a pasted token {@link mask} keeps.
   *
   * The kind marker plus eight characters, which is the bay rule
   * (`HostTokenService.PREFIX_LENGTH` is `est_` plus eight) applied to a
   * credential Lore did not mint. Eight AFTER the marker and not eight in
   * total: `cfut_` is five characters, so a total of eight would show three
   * characters of the token and name nothing.
   */
  public static readonly MASK_LENGTH_AFTER_MARKER = 8;

  /**
   * The marker of an account-owned token, which verifies through the
   * account's own endpoint rather than the user's.
   */
  public static readonly ACCOUNT_TOKEN_MARKER = "cfat_";

  /**
   * The marker of a user token. A legacy token is 40 characters with no
   * marker at all and verifies the same way this one does.
   */
  public static readonly USER_TOKEN_MARKER = "cfut_";

  /**
   * One `GET` per group, after the identity probe. Nothing is cached: a save
   * is rare and the answer has to be current.
   *
   * ⚠️ The order is what a person reads: the probes run together, and when
   * several fail the first one here is the one {@link check} names.
   *
   * ⚠️ There is **no workers.dev subdomain probe**. It proved the same group
   * as `workers`, and `GET /accounts/{id}/workers/subdomain` answers error
   * `10007` for an account that never registered one, which a permission
   * probe would misread and use to refuse a perfectly valid token.
   *
   * ⚠️ There is **no zone probe**. Every app Lore deploys uses a plain
   * custom domain, which `BuildCloudflareTask.enhanceDomain` emits as
   * `custom_domain: true` and Cloudflare serves from
   * `PUT /accounts/{id}/workers/domains` under "Workers Scripts: Edit": the
   * `workers` probe already proves it. Wildcard hosts
   * are out of scope (owner's ruling, 2026-09-06).
   *
   * ⚠️ **Verified against the deploy on 2026-09-07 (#1517), and unchanged.**
   * The contract above says this table moves when the real calls are known;
   * they are now, and they need nothing it does not already carry.
   * `CloudflareDeployClient` makes seven calls, and all seven land inside two
   * of these groups:
   *
   * | call | group |
   * | --- | --- |
   * | assets upload session | `workers` |
   * | asset batch upload | `workers` |
   * | `workers.scripts.update` | `workers` |
   * | `workers.scripts.schedules.update` | `workers` |
   * | `workers.domains.update` | `workers` |
   * | `workers.scripts.subdomain.create` | `workers`, and see below |
   * | `queues.consumers.create` | `queues` |
   *
   * `d1`, `kv` and `r2` are proved for provisioning rather than for the
   * upload, which is why they stay. The subdomain call is the one whose
   * failure a probe could not have predicted, so the guide now says what a
   * deploy-time refusal from it means.
   */
  public static readonly PERMISSION_PROBES: readonly CloudflarePermissionProbe[] =
    [
      {
        key: "account",
        path: "",
        subject: "this account",
        permission: "Account Settings: Read",
      },
      {
        key: "workers",
        path: "/workers/scripts",
        subject: "Workers",
        permission: "Workers Scripts: Edit",
      },
      {
        key: "d1",
        path: "/d1/database",
        subject: "D1",
        permission: "D1: Edit",
      },
      {
        key: "kv",
        path: "/storage/kv/namespaces",
        subject: "Workers KV",
        permission: "Workers KV Storage: Edit",
      },
      {
        key: "r2",
        path: "/r2/buckets",
        subject: "Workers R2",
        permission: "Workers R2 Storage: Edit",
      },
      {
        key: "queues",
        path: "/queues",
        subject: "Queues",
        permission: "Queues: Edit",
      },
      // A host's front door (#E200, #Q4859): the tunnel Lore creates, and
      // the notification policy that tells its owner the tunnel is down
      // (#Q4863). DNS: Edit is zone-scoped, so it is checked per zone at
      // adopt time instead (`CloudflareTunnelApi.canEditDns`).
      {
        key: "tunnel",
        path: "/cfd_tunnel?per_page=1",
        subject: "Cloudflare Tunnel",
        permission: "Cloudflare Tunnel: Edit",
      },
      {
        key: "notifications",
        path: "/alerting/v3/policies",
        subject: "Notifications",
        permission: "Notifications: Edit",
      },
    ];

  /**
   * The probes each account capability needs (#E206): an account lent for
   * `ingress` only is not refused for a missing Workers permission, nor a
   * deploy account for a missing tunnel one. The account probe is both's.
   * A host's check runs every probe, as it always did.
   */
  public static readonly CAPABILITY_PROBES: Readonly<
    Record<string, readonly string[]>
  > = {
    deploy: ["account", "workers", "d1", "kv", "r2", "queues"],
    ingress: ["account", "tunnel", "notifications"],
  };

  /**
   * What the three callers say when Cloudflare could not be reached. One
   * sentence, so the form, the drawer and the log agree.
   */
  public static readonly UNREACHABLE =
    "Cloudflare could not be reached, try again";

  protected readonly probes = $inject(CloudflareProbeService);
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * The first characters of a token, enough for a person to tell two apart
   * and far too few to reconstruct one.
   */
  mask(token: string): string {
    const marker = [
      HostCloudflareService.USER_TOKEN_MARKER,
      HostCloudflareService.ACCOUNT_TOKEN_MARKER,
    ].find((it) => token.startsWith(it));
    const kept =
      (marker?.length ?? 0) + HostCloudflareService.MASK_LENGTH_AFTER_MARKER;
    return token.slice(0, kept);
  }

  /**
   * Proves a token against the account it names: identity first and alone, so
   * a refused token stops there, then one probe per permission group, all
   * together (#Q6224). Their answers are judged in the table's order, never
   * in the order they arrive.
   *
   * Called before an account's token is written, and when it is verified
   * again.
   */
  async check(
    input: {
      accountId: string;
      token: string;
    },
    /**
     * Only these probe keys (an account's capabilities, #E206); every probe
     * when absent.
     */
    keys?: readonly string[],
  ): Promise<CloudflareTokenCheck> {
    const identity = await this.checkIdentity(input);
    if (identity.outcome !== "passed") {
      return identity;
    }

    const answers = await Promise.all(
      HostCloudflareService.PERMISSION_PROBES.filter(
        (it) => !keys || keys.includes(it.key),
      ).map(async (probe) => ({
        probe,
        answer: await this.probes.get(
          `/accounts/${input.accountId}${probe.path}`,
          input.token,
        ),
      })),
    );

    let accountName: string | undefined;
    for (const { probe, answer } of answers) {
      if (answer.ok) {
        if (
          probe.key === "account" &&
          typeof answer.result?.name === "string"
        ) {
          accountName = answer.result.name;
        }
        continue;
      }
      if (this.isTransportFailure(answer.status)) {
        return {
          outcome: "inconclusive",
          message: HostCloudflareService.UNREACHABLE,
        };
      }
      // The account probe fails two ways that look identical on the wire,
      // and the wrong-account one is the more confusing of the two, so the
      // sentence names both and the dialog puts it beside the account id.
      if (probe.key === "account") {
        return {
          outcome: "failed",
          field: "accountId",
          message: `Lore could not read Cloudflare account ${input.accountId} with this token. Either the account id is wrong, or the token is missing "Account Settings: Read".`,
        };
      }
      return {
        outcome: "failed",
        field: "token",
        message: `This token cannot reach ${probe.subject} on this account. Add "${probe.permission}" to it and try again.`,
      };
    }

    return { outcome: "passed", expiresAt: identity.expiresAt, accountName };
  }

  /**
   * Token validity and expiry, through the endpoint that matches the kind.
   *
   * A `cfat_` token is account-owned and verifies through the account's
   * endpoint; a `cfut_` or legacy token verifies through the user's. Three
   * failures with three sentences, none of which is a missing permission:
   * expired, disabled (revoked or switched off at Cloudflare), and a
   * `not_before` still in the future.
   */
  protected async checkIdentity(input: {
    accountId: string;
    token: string;
  }): Promise<CloudflareTokenCheck> {
    const path = input.token.startsWith(
      HostCloudflareService.ACCOUNT_TOKEN_MARKER,
    )
      ? `/accounts/${input.accountId}/tokens/verify`
      : "/user/tokens/verify";

    const answer = await this.probes.get(path, input.token);
    if (this.isTransportFailure(answer.status)) {
      return {
        outcome: "inconclusive",
        message: HostCloudflareService.UNREACHABLE,
      };
    }
    if (!answer.ok) {
      return {
        outcome: "failed",
        field: "token",
        message: "Cloudflare did not accept this token",
      };
    }

    const status = answer.result?.status;
    if (status === "expired") {
      return {
        outcome: "failed",
        field: "token",
        message: "This Cloudflare token has expired",
      };
    }
    if (status && status !== "active") {
      return {
        outcome: "failed",
        field: "token",
        message:
          "This Cloudflare token is disabled; enable it at Cloudflare or mint a new one",
      };
    }

    const notBefore = answer.result?.not_before;
    if (notBefore && Date.parse(notBefore) > this.dateTime.nowMillis()) {
      return {
        outcome: "failed",
        field: "token",
        message: `This Cloudflare token is not valid before ${notBefore}`,
      };
    }

    return {
      outcome: "passed",
      expiresAt: answer.result?.expires_on ?? undefined,
    };
  }

  /**
   * Whether an answer means "Lore could not ask" rather than "Cloudflare
   * said no".
   *
   * `0` is a network error or a timeout; a `429` is Cloudflare asking to be
   * asked later; a `5xx` is Cloudflare failing. None of the three is
   * evidence about the token, and treating any of them as one is how an
   * outage becomes a fleet of invalid accounts.
   */
  protected isTransportFailure(status: number): boolean {
    return status === 0 || status === 429 || status >= 500;
  }
}
