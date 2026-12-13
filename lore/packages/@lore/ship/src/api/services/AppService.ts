import { AccountService } from "@lore/core/api";
import {
  APP_NAME_PATTERN,
  SIGIL_NAME_PAIR_MAX_LENGTH,
  hostProjects,
  hosts,
} from "@lore/core/schemas";
import { $inject, Alepha } from "alepha";
import { $repository, DbConflictError } from "alepha/orm";
import { BadRequestError, ConflictError, NotFoundError } from "alepha/server";

import { type AppInstance, appInstances } from "../entities/appInstances.ts";
import { SIGIL_KINDS, sigils, type Sigil } from "../entities/sigils.ts";
import { defaultAppInstance } from "../schemas/defaultAppInstance.ts";
import { AppSecretService } from "./AppSecretService.ts";
import { SigilTokenService } from "./SigilTokenService.ts";
import { StackMachines } from "./StackMachines.ts";

/**
 * What an app instance IS, stated once: how its two names are normalised, what
 * makes the pair unique, which host it may point at, and what deleting one
 * takes with it.
 *
 * Every write to `app_instances` goes through here, and so does every write to
 * `sigils.name`, which is a mirror of this table (see {@link mirrorName}).
 * `AppController` (#1768) is the HTTP door; the rules are here so the MCP shim
 * (#1778) and the create dialog cannot disagree with it.
 *
 * Auth is deliberately NOT enforced here, following `AreaService`: every caller
 * has already run `ProjectSecurityService.assertOwner` or `assertMember`, and a
 * service that re-checked would need a token it has no business holding. The
 * one exception is {@link setHost}'s lending check, which is not
 * authorization of the caller but validation of the reference itself.
 */
export class AppService {
  protected readonly instances = $repository(appInstances);
  protected readonly sigils = $repository(sigils);
  protected readonly grants = $repository(hostProjects);
  protected readonly hosts = $repository(hosts);
  protected readonly accounts = $inject(AccountService);
  protected readonly onMachines = $inject(StackMachines);
  protected readonly tokens = $inject(SigilTokenService);
  protected readonly secrets = $inject(AppSecretService);
  protected readonly alepha = $inject(Alepha);

  /**
   * Normalises one half of the pair, then checks it.
   *
   * Normalised BEFORE it is validated, exactly as `SigilController.claimName`
   * does, and for the same two reasons: `appNameSchema` carries the length only
   * (a pattern folded into the schema would refuse `Lore-Staging` outright
   * instead of normalising it), and the case is not a distinction anyone means
   * in a URL segment.
   *
   * `label` names which half, because "an app name" and "an environment name"
   * are two fields on one dialog and a message that named neither would leave
   * an operator guessing which one it meant.
   */
  normalize(raw: string, label: "app" | "environment"): string {
    const value = raw.trim().toLowerCase();
    if (!APP_NAME_PATTERN.test(value)) {
      throw new BadRequestError(
        `An ${label} name may only contain lowercase letters, digits and hyphens, and must start and end with a letter or digit`,
      );
    }
    return value;
  }

  /**
   * Refuses a pair too long to mirror onto `sigils.name`.
   *
   * ⚠️ Load-bearing, and the failure it prevents is not a bad request. Both
   * halves are `max(64)` on the way in, so an unchecked pair reaches 129
   * characters against a column validated at `max(100)` **on read** - and a row
   * that fails its column's schema does not read as `undefined`, it throws
   * every query that touches the table. That is the `projects.features`
   * incident of 2026-08-05 from the same direction, and it would land on
   * `sigils`, which the errors inbox and the insights page both read.
   *
   * Checked on create and on every rename, whether or not the instance has a
   * sigil today: one may be minted tomorrow and the pair would already be
   * illegal.
   */
  assertPairFits(app: string, env: string): void {
    if (app.length + env.length > SIGIL_NAME_PAIR_MAX_LENGTH) {
      throw new BadRequestError(
        `An app and environment name may not exceed ${SIGIL_NAME_PAIR_MAX_LENGTH} characters together`,
      );
    }
  }

  /**
   * What `sigils.name` holds once a sigil belongs to an instance.
   *
   * The column cannot be left alone: it is `NOT NULL`, unique on
   * `(projectId, name)`, and read as a display label by
   * `ProjectErrorController.listProjectErrors`, `InsightsController.labels`,
   * `DashboardMetricRegistry.scopeNames`, `LoreAudits` and MCP `sigil_list`.
   * Two instances of `acme` with two sigils cannot both be named `acme`.
   *
   * `/` is outside `APP_NAME_PATTERN`, so a mirror can never collide with a
   * pre-v3 name, and `(app, env)` is unique, so the mirror satisfies the
   * existing index for free. Every reader keeps working with zero joins and
   * shows the instance, which is what a label should show now.
   *
   * Rejected: dropping the unique index and keeping `name = app`, which gives
   * three identical labels for three instances; and joining `app_instances` in
   * the four readers, which is four places to get a label wrong.
   */
  mirrorName(app: string, env: string): string {
    return `${app}/${env}`;
  }

  /**
   * The instance a bare `/apps/:app` means, and the one the `sigil_create` shim
   * mints into.
   *
   * The rule itself is `defaultAppInstance`, which the `/apps/:app` redirect
   * also reads: that one runs in the browser and cannot inject this service, so
   * the rule lives in a module both can import rather than being stated twice.
   * This method is the server-side door onto it, and nothing more.
   *
   * ⚠️ It took a `defaultEnv` argument until #Q2135, threaded from the
   * project row so a project-wide preference could outrank the rule. That
   * setting is gone: it answered a per-app question with one project-wide
   * value, so it could only ever be wrong for an app whose single copy was
   * called something else.
   */
  async defaultInstance(
    projectId: number,
    app: string,
  ): Promise<AppInstance | undefined> {
    const rows = await this.instances.findMany({
      where: { projectId: { eq: projectId }, app: { eq: app } },
    });
    return defaultAppInstance(rows, app);
  }

  /**
   * Loads one instance by its pair, or answers 404.
   *
   * The project filter is the cross-project guard, the same one `loadSigil`
   * carries: without it a pair from another project would resolve and the
   * caller's owner check would have passed on the wrong project.
   */
  async load(
    projectId: number,
    app: string,
    env: string,
  ): Promise<AppInstance> {
    const instance = await this.instances.findOne({
      where: {
        projectId: { eq: projectId },
        app: { eq: app },
        env: { eq: env },
      },
    });
    if (!instance) {
      throw new NotFoundError("App not found");
    }
    return instance;
  }

  /**
   * Creates an instance, and mints nothing.
   *
   * That is the point of the epic: you type two names and get a deploy target.
   * A sigil is an unlock added afterwards from the instance's own Settings
   * (#1769), never a side effect of naming an app.
   *
   * The duplicate is refused twice, the shape `createSigil` uses: the `findOne`
   * names the clash in a message an operator reads, and the `DbConflictError`
   * catch covers the window between that read and the insert. The unique index
   * is what guarantees integrity; the check only explains it.
   */
  async create(input: {
    projectId: number;
    app: string;
    env: string;
    url?: string;
    /**
     * ⚠️ Accepted on CREATE only, and there is no setter anywhere else. See
     * the column's own doc: the claim is made about a copy that holds nothing
     * yet, and cannot be revised once it stops being true.
     */
    ephemeral?: boolean;
    createdBy?: string;
  }): Promise<AppInstance> {
    const app = this.normalize(input.app, "app");
    const env = this.normalize(input.env, "environment");
    this.assertPairFits(app, env);
    const url = input.url === undefined ? null : this.readUrl(input.url);

    const clash = await this.instances.findOne({
      where: {
        projectId: { eq: input.projectId },
        app: { eq: app },
        env: { eq: env },
      },
    });
    if (clash) {
      throw new ConflictError(`"${app}/${env}" already exists`);
    }

    try {
      return await this.instances.create({
        projectId: input.projectId,
        app,
        env,
        ...(url ? { url } : {}),
        ...(input.ephemeral === undefined
          ? {}
          : { ephemeral: input.ephemeral }),
        ...(input.createdBy ? { createdBy: input.createdBy } : {}),
      });
    } catch (error) {
      if (error instanceof DbConflictError) {
        throw new ConflictError(`"${app}/${env}" already exists`);
      }
      throw error;
    }
  }

  /**
   * Mints this instance's sigil, names it after the instance, and links it.
   *
   * One sigil per instance: a second credential for one deployed copy would
   * split its history in two and make every aggregate wrong, which is what
   * `rotateSigil` exists to avoid. The 409 is the caller's answer.
   *
   * ⚠️ **The orphan cleanup is load-bearing.** D1 gives no transaction across
   * the insert and the link, and a sigil whose `app_instances.sigilId` never
   * landed is not inert: it is a live credential that `POST /sigils/ingest`
   * accepts, writing rows attributed to a project through a token no page can
   * show, rotate or delete. Deleting it before rethrowing is the only way back,
   * because nothing else in the app can ever reach it.
   */
  async createSigil(
    instance: AppInstance,
    input: { kinds: string[]; createdBy?: string },
  ): Promise<{ sigil: Sigil; token: string }> {
    if (instance.sigilId) {
      throw new ConflictError(
        `"${instance.app}/${instance.env}" already has a sigil`,
      );
    }
    this.assertPairFits(instance.app, instance.env);

    const minted = await this.tokens.mint(instance.projectId);
    const created = await this.sigils.create({
      projectId: instance.projectId,
      name: this.mirrorName(instance.app, instance.env),
      tokenHash: minted.hash,
      tokenPrefix: minted.prefix,
      kinds: input.kinds,
      ...(input.createdBy ? { createdBy: input.createdBy } : {}),
    });

    try {
      await this.instances.updateById(instance.id, { sigilId: created.id });
    } catch (error) {
      await this.sigils.deleteById(created.id);
      throw error;
    }

    return { sigil: created, token: minted.token };
  }

  /**
   * The variable an app reports with, and the sink it reports to. Both are
   * written (#Q4778): the reporting package's default sink is Lore's public
   * instance, and a copy reports to the Lore that deployed it.
   */
  public static readonly SIGIL_KEY = "SIGIL_KEY";
  public static readonly SIGIL_SINK = "SIGIL_SINK";

  /**
   * Where a copy this Lore enrols reports: this Lore's own `PUBLIC_URL`,
   * without its trailing slash. Undefined when it has none, and then nothing
   * is written: a guess would send the copy's telemetry somewhere else.
   */
  public sinkUrl(): string | undefined {
    return (
      String(this.alepha.env.PUBLIC_URL ?? "")
        .trim()
        .replace(/\/+$/, "") || undefined
    );
  }

  /**
   * Give a copy a sigil and put its key straight into that copy's environment.
   *
   * ## ⚠️ This is the only moment the key can ever be stored
   *
   * `sigils` keeps a `tokenHash` and a `tokenPrefix`, never the token. Lore
   * holds the plaintext for the length of {@link createSigil} and then cannot
   * produce it again for anybody, itself included. So "mint it and write it
   * into the environment" has to be one operation: there is no later call that
   * could finish the job.
   *
   * That is also why a copy which already has a sigil and no stored key is
   * **refused rather than repaired**. The only way to put a key in that
   * copy's environment is to mint a new one, and rotating silently would stop
   * an app that is reporting happily with the key its operator pasted.
   *
   * ## The token never crosses the wire
   *
   * Minting and storing happen here, so no response carries it and no client
   * ever holds it. `createSigil` on its own still answers the token once,
   * which is the flow for an operator who wants to paste it somewhere Lore
   * does not manage.
   */
  async provisionSigil(
    instance: AppInstance,
    input: { kinds?: string[]; createdBy?: string } = {},
  ): Promise<{ minted: boolean }> {
    const stored = await this.secrets.has(instance.id, AppService.SIGIL_KEY);

    if (instance.sigilId) {
      if (stored) {
        // Already reporting, with a key this copy carries. Nothing to do, and
        // saying so beats minting a second credential that splits its history.
        return { minted: false };
      }
      throw new ConflictError(
        `"${instance.app}/${instance.env}" already has a sigil, and Lore cannot put its key into this copy's environment: only a hash is kept. Rotate the sigil to mint a key that can be stored, or set ${AppService.SIGIL_KEY} yourself.`,
      );
    }

    const { token } = await this.createSigil(instance, {
      kinds: input.kinds ?? [...SIGIL_KINDS],
      ...(input.createdBy ? { createdBy: input.createdBy } : {}),
    });

    await this.secrets.set({
      instanceId: instance.id,
      key: AppService.SIGIL_KEY,
      value: token,
      ...(input.createdBy ? { updatedBy: input.createdBy } : {}),
    });

    // Always: the copy reports to this Lore, not the default sink (#Q4778).
    const sink = this.sinkUrl();
    if (sink) {
      await this.secrets.set({
        instanceId: instance.id,
        key: AppService.SIGIL_SINK,
        value: sink,
        ...(input.createdBy ? { updatedBy: input.createdBy } : {}),
      });
    }

    return { minted: true };
  }

  /**
   * Renames either half, and carries the `sigils.name` mirror with it.
   *
   * One method for both halves because they are one uniqueness rule and one
   * mirror: renaming them in two calls would leave a window where the pair is
   * `acme/staging` in this table and `acme/production` in `sigils`, and nothing
   * would ever repair it.
   *
   * An omitted half means "leave it alone", the shape every update body in this
   * codebase has. Renaming to the pair it already holds is a no-op rather than
   * a collision with itself.
   */
  async rename(
    instance: AppInstance,
    input: { app?: string; env?: string },
  ): Promise<AppInstance> {
    const app =
      input.app === undefined ? instance.app : this.normalize(input.app, "app");
    const env =
      input.env === undefined
        ? instance.env
        : this.normalize(input.env, "environment");

    if (app === instance.app && env === instance.env) {
      return instance;
    }
    this.assertPairFits(app, env);

    const clash = await this.instances.findOne({
      where: {
        projectId: { eq: instance.projectId },
        app: { eq: app },
        env: { eq: env },
      },
    });
    if (clash && clash.id !== instance.id) {
      throw new ConflictError(`"${app}/${env}" already exists`);
    }

    await this.instances.updateById(instance.id, { app, env });

    // The mirror, in the same method for the reason above. Nothing else writes
    // this column: `updateSigil` lost its `name` field when this landed.
    if (instance.sigilId) {
      await this.sigils.updateById(instance.sigilId, {
        name: this.mirrorName(app, env),
      });
    }

    return { ...instance, app, env };
  }

  /**
   * Points this instance at a host the project has been LENT, or clears it.
   *
   * ⚠️ Validated against `host_projects` and never against `hosts`. An
   * host belongs to its home project and is lent to others (folio #1194, epic #E126); resolving
   * the id against the hosts table directly would let a project point at an
   * host it was never given, which is folio #96's `targetId` hole wearing a
   * foreign key. The 404 rather than a 403 is deliberate too: a project that
   * was never lent a host should not be able to learn that it exists.
   *
   * This is the one write path for the column, which is what lets epic #1's
   * deploy resolve the host server-side from the row. A client that could
   * name its own host at deploy time could deploy into somebody else's cloud
   * account.
   */
  async setHost(
    instance: AppInstance,
    hostId: string | null,
  ): Promise<AppInstance> {
    // ⚠️ A move keeps `resourceHostId`, the host the copy last deployed
    // to: its instance still runs there under its name, which
    // `ResourceNameService.assertFree` keeps from any other copy until this one
    // deploys elsewhere. Its Backups tab acts only where both agree.
    if (hostId === null) {
      await this.instances.updateById(instance.id, { hostId: null });
      return { ...instance, hostId: undefined };
    }

    const grant = await this.grants.findOne({
      where: {
        hostId: { eq: hostId },
        projectId: { eq: instance.projectId },
      },
    });
    if (!grant) {
      throw new NotFoundError("This project has no such host");
    }

    if (hostId === instance.hostId) {
      return instance;
    }
    // A copy deploys to a host or to an account (#Q4959): the host replaces
    // the account, whose `resourceAccountId` stays, as `resourceHostId` does.
    await this.instances.updateById(instance.id, {
      hostId,
      accountId: null,
      machineId: null,
    });
    return { ...instance, hostId, accountId: undefined, machineId: undefined };
  }

  /**
   * Points this instance at a machine (the TypeScript Bay, #Q5091) lent to
   * its project, or clears it. Exclusive with {@link setHost} and
   * {@link setAccount}: setting one clears the others.
   *
   * Refused as a 404, for the reason {@link setHost} gives, unless the
   * machine is lent to the project (`machine_projects`, its home included).
   * Whether it runs apps is the deploy's question (`DeployGate`), so a copy
   * can be pointed at a machine before apps are turned on there. A copy
   * whose resources live in a Cloudflare account is refused: a machine runs
   * what a Bay runs.
   */
  async setMachine(
    instance: AppInstance,
    machineId: string | null,
  ): Promise<AppInstance> {
    if (machineId === null) {
      await this.instances.updateById(instance.id, { machineId: null });
      return { ...instance, machineId: undefined };
    }
    if (machineId === instance.machineId) {
      return instance;
    }
    const machine = await this.onMachines.lent(instance.projectId, machineId);
    if (!machine) {
      throw new NotFoundError("This project has no such machine");
    }
    const host = instance.hostId
      ? await this.hosts.findById(instance.hostId)
      : undefined;
    const home = instance.resourceName
      ? await this.resourceHomeOf(instance)
      : undefined;
    if (
      instance.accountId ||
      host?.type === "cloudflare" ||
      home?.cloudflareAccountId
    ) {
      throw new BadRequestError(
        `${instance.app}/${instance.env} runs as a Cloudflare Worker. A machine runs Node and Bun builds: create a new copy for it.`,
      );
    }
    await this.instances.updateById(instance.id, {
      machineId,
      hostId: null,
      accountId: null,
    });
    return {
      ...instance,
      machineId,
      hostId: undefined,
      accountId: undefined,
    };
  }

  /**
   * Points this instance at an account serving `deploy` in its project
   * (#Q4959, epic #E206), or clears it. Exclusive with {@link setHost}.
   *
   * Refused, as a 404 for the reason {@link setHost} gives, unless the
   * account is held by or lent to the project with `deploy`, and refused
   * when revoked or expired.
   *
   * ## ⚠️ Repointing a deployed copy from a Cloudflare host
   *
   * The two production Cloudflare hosts are not migrated (#E206's review):
   * an account is created for the same Cloudflare account and each copy is
   * repointed by hand. The copy keeps its `resourceName`, so its next deploy
   * finds every Worker, D1 and R2 by name, which holds only when the account
   * writes into the SAME Cloudflare account as the host: any other is refused.
   * `resourceHostId` is carried into `resourceAccountId`, so the name stays
   * held where it runs.
   */
  async setAccount(
    instance: AppInstance,
    accountId: string | null,
  ): Promise<AppInstance> {
    if (accountId === null) {
      await this.instances.updateById(instance.id, { accountId: null });
      return { ...instance, accountId: undefined };
    }
    if (accountId === instance.accountId) {
      return instance;
    }

    const refusal = await this.accounts.refusalFor(
      instance.projectId,
      { id: accountId },
      "deploy",
    );
    if (refusal) {
      throw new NotFoundError(refusal);
    }
    const account = await this.accounts.get(accountId);
    if (account.provider !== "cloudflare") {
      throw new BadRequestError(
        `The account '${account.name}' is not a Cloudflare account, so it cannot run a Workers deploy.`,
      );
    }

    // Judged by where the copy's resources live, never by what it points at
    // now: clearing its host first, or going from one account to another,
    // must not skip the check.
    const host = instance.hostId
      ? await this.hosts.findById(instance.hostId)
      : undefined;
    if (host?.type === "bay") {
      throw new BadRequestError(
        `${instance.app}/${instance.env} deploys to the Bay machine '${host.slug}'. A Cloudflare account runs Workers only: create a new copy for it.`,
      );
    }
    if (instance.machineId) {
      throw new BadRequestError(
        `${instance.app}/${instance.env} deploys to a machine. A Cloudflare account runs Workers only: create a new copy for it.`,
      );
    }
    const home = instance.resourceName
      ? await this.resourceHomeOf(instance)
      : undefined;
    if (home?.bay) {
      throw new BadRequestError(
        `${instance.app}/${instance.env} was deployed on the Bay machine '${home.label}'. A Cloudflare account runs Workers only: create a new copy for it.`,
      );
    }
    if (
      home?.cloudflareAccountId &&
      (typeof account.config.accountId === "string"
        ? account.config.accountId
        : "") !== home.cloudflareAccountId
    ) {
      throw new BadRequestError(
        `${instance.app}/${instance.env} runs in the Cloudflare account of '${home.label}', and '${account.name}' writes into another one: its next deploy would create an empty Worker, database and bucket. Choose an account for the same Cloudflare account.`,
      );
    }

    const carried =
      instance.resourceHostId && !instance.resourceAccountId
        ? { resourceAccountId: accountId }
        : {};
    await this.instances.updateById(instance.id, {
      accountId,
      hostId: null,
      machineId: null,
      ...carried,
    });
    return {
      ...instance,
      accountId,
      hostId: undefined,
      machineId: undefined,
      ...carried,
    };
  }

  /**
   * Where a deployed copy's resources live: the account or the host its
   * first deploy named them in, with that Cloudflare account's id, or a Bay
   * machine. Undefined when neither is known any more.
   */
  protected async resourceHomeOf(
    instance: AppInstance,
  ): Promise<
    { label: string; cloudflareAccountId?: string; bay?: boolean } | undefined
  > {
    if (instance.resourceAccountId) {
      const account = await this.accounts
        .get(instance.resourceAccountId)
        .catch(() => undefined);
      if (account) {
        return {
          label: account.name,
          cloudflareAccountId:
            typeof account.config.accountId === "string"
              ? account.config.accountId
              : undefined,
        };
      }
    }
    if (instance.resourceHostId) {
      const host = await this.hosts.findById(instance.resourceHostId);
      if (host) {
        return {
          label: host.slug,
          cloudflareAccountId: host.accountId ?? undefined,
          bay: host.type === "bay",
        };
      }
      // A machine's id, for a copy last deployed on one (#Q5091).
      const machine = await this.onMachines.lent(
        instance.projectId,
        instance.resourceHostId,
      );
      if (machine) {
        return { label: machine.slug, bay: true };
      }
    }
    return undefined;
  }

  /**
   * Pins the address of this copy, or clears it.
   *
   * The empty string is the way to clear it, and it has to be: every other
   * field here is a choice among values, this one is free text whose absence is
   * meaningful. With omission as the only "no", an operator who pinned the
   * wrong address could never get back to the detected one.
   */
  async setUrl(instance: AppInstance, raw: string): Promise<AppInstance> {
    const url = this.readUrl(raw);
    await this.instances.updateById(instance.id, { url });
    return { ...instance, url: url ?? undefined };
  }

  /**
   * Sets the hosts a Bay copy answers on, canonical first, or clears them.
   *
   * `null` or an empty list clears the list, handing the copy's domains back
   * to Bay, which keeps what it serves. Each entry is a bare host (no
   * scheme, port or path), lowercased; duplicates keep the first. Applied on
   * the copy's next deploy to its Bay host (#Q3796).
   */
  async setDomains(
    instance: AppInstance,
    raw: string[] | null,
  ): Promise<AppInstance> {
    const domains = raw?.length ? this.readDomains(raw) : null;
    await this.instances.updateById(instance.id, { domains });
    return { ...instance, domains: domains ?? undefined };
  }

  /**
   * Reads a list of bare hosts, or refuses it: what Bay's connector checks
   * too, said here first so a bad entry is refused before any deploy.
   */
  readDomains(raw: string[]): string[] {
    const label = "[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?";
    const host = new RegExp(`^${label}(\\.${label})+$`);
    const out: string[] = [];
    for (const entry of raw) {
      const domain = entry.trim().toLowerCase().replace(/\.$/, "");
      if (domain.length > 253 || !host.test(domain)) {
        throw new BadRequestError(
          `"${entry}" is not a host name: pass the host alone, like app.example.com, with no scheme, port or path`,
        );
      }
      if (!out.includes(domain)) {
        out.push(domain);
      }
    }
    if (out.length > 20) {
      throw new BadRequestError("A copy answers on at most 20 domains");
    }
    return out;
  }

  /**
   * Reads the operator's app URL, or refuses it.
   *
   * `null` for blank, which is what clears the override and hands the answer
   * back to the host the app reports from.
   *
   * Only `http` and `https` are accepted, and that is the whole point of
   * parsing rather than storing the string: this value becomes an `href` on a
   * page a project's members read, so `javascript:` - which `new URL()` parses
   * perfectly happily - has to be refused here rather than escaped there.
   * Relative input is refused too: a link that resolves against Lore's own
   * origin points at Lore, which is never what the operator meant.
   *
   * Moved here from `SigilController` with the column it validates: the address
   * belongs to the instance now, and `updateSigil` lost both.
   */
  readUrl(raw: string): string | null {
    const value = raw.trim();
    if (!value) {
      return null;
    }

    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      throw new BadRequestError(
        "An app URL must be absolute, like https://example.com",
      );
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new BadRequestError("An app URL must be http or https");
    }

    // A bare origin keeps no trailing slash: `https://example.com/` and
    // `https://example.com` are the same address, and only one of them should
    // ever be shown.
    return parsed.pathname === "/" && !parsed.search && !parsed.hash
      ? parsed.origin
      : parsed.href;
  }

  /**
   * Removes an instance, and the sigil it holds.
   *
   * Enforced here rather than by a database rule, the way `ArtifactService`
   * enforces `fileId`: the foreign key is `set null` in the other direction
   * (deleting a credential must not delete a deploy target), so the cascade
   * this direction wants cannot be expressed as a constraint.
   *
   * ⚠️ Deleting the sigil takes that app's views, uniques, vitals and error
   * groups with it - all four tables cascade on `sigilId`. That is the cost the
   * confirmation dialog spells out, and it is why rotating exists.
   *
   * **Deleting an instance undeploys nothing.** It removes Lore's record of a
   * deployed copy, not the copy.
   */
  async delete(instance: AppInstance): Promise<void> {
    await this.instances.deleteById(instance.id);
    if (instance.sigilId) {
      await this.sigils.deleteById(instance.sigilId);
    }
  }
}
