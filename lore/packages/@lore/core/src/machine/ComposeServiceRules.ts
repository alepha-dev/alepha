/**
 * What Bay lets a compose file write: one service key by key, a network, and
 * which of the bundle's paths may be mounted together.
 *
 * One list for both products: Bay refuses a stack by it on the machine, and
 * Lore refuses the same file at upload, in the same words. A copy on Lore's
 * side fell behind twice, and the file then failed at deploy only (#Q6405).
 *
 * Only what the file says by itself. What needs the bundle's content or the
 * environment (a file the bundle lacks, `depends_on`, a missing image) stays
 * with each side.
 */
export class ComposeServiceRules {
  /**
   * The service keys Bay accepts. Any other is refused, so a key a later
   * Compose adds is refused until somebody has read what it reaches: a list
   * of refused keys let `use_api_socket` hand a stack the Docker socket
   * (#Q6395). Some are accepted for certain values only, see `problems`.
   */
  protected static readonly SERVICE_KEYS = new Set([
    "attach",
    "blkio_config",
    "cap_drop",
    "cgroup",
    "command",
    "configs",
    "cpu_count",
    "cpu_percent",
    "cpu_period",
    "cpu_quota",
    "cpu_rt_period",
    "cpu_rt_runtime",
    "cpu_shares",
    "cpus",
    "cpuset",
    "depends_on",
    "deploy",
    "develop",
    "dns",
    "dns_opt",
    "dns_search",
    "domainname",
    "entrypoint",
    "env_file",
    "environment",
    "expose",
    "extends",
    "extra_hosts",
    "group_add",
    "healthcheck",
    "hostname",
    "image",
    "init",
    "ipc",
    "isolation",
    "label_file",
    "labels",
    "links",
    "logging",
    "mac_address",
    "mem_limit",
    "mem_reservation",
    "mem_swappiness",
    "memswap_limit",
    "network_mode",
    "networks",
    "oom_kill_disable",
    "oom_score_adj",
    "pid",
    "pids_limit",
    "platform",
    "ports",
    "post_start",
    "pre_stop",
    "privileged",
    "profiles",
    "pull_policy",
    "pull_refresh_after",
    "read_only",
    "restart",
    "scale",
    "secrets",
    "shm_size",
    "stdin_open",
    "stop_grace_period",
    "stop_signal",
    "storage_opt",
    "tmpfs",
    "tty",
    "ulimits",
    "user",
    "userns_mode",
    "uts",
    "volumes",
    "volumes_from",
    "working_dir",
  ]);
  /**
   * The keys refused with a reason of their own. `devices` and the ones after
   * it reach the host as surely as `privileged`: a raw disk, a capability that
   * mounts it, a profile switched off, the host's cgroup or a kernel knob.
   */
  protected static readonly REFUSED_KEYS: Record<string, string> = {
    container_name:
      "container_name is not allowed: Bay names containers after the stack environment, so staging and production never collide",
    build:
      "build is not allowed: Bay builds nothing on the host; push an image or an archive instead",
    use_api_socket:
      "use_api_socket is not allowed: it mounts the Docker socket, which is root on the host",
    provider:
      "provider is not allowed: Compose runs it as a program on the host, outside any container",
    external_links:
      "external_links is not allowed: it reaches a container outside the stack",
    devices: "devices is not allowed on Bay",
    device_cgroup_rules: "device_cgroup_rules is not allowed on Bay",
    cap_add: "cap_add is not allowed on Bay",
    security_opt: "security_opt is not allowed on Bay",
    sysctls: "sysctls is not allowed on Bay",
    cgroup_parent: "cgroup_parent is not allowed on Bay",
    gpus: "gpus is not allowed: it hands the container a device of the host, as devices does",
    runtime:
      "runtime is not allowed: containers run with the host's default runtime",
    annotations:
      "annotations is not allowed: the host's container runtime reads them, and what they reach depends on it",
  };
  /**
   * The log drivers that write where Docker keeps a container's log. Any other
   * sends it elsewhere, from the root daemon: `syslog` opens a socket of the
   * host the file names.
   */
  protected static readonly LOG_DRIVERS = ["json-file", "local"];
  /**
   * The one network driver: `macvlan`, `ipvlan` and `host` put a container on
   * the machine's own network.
   */
  protected static readonly NETWORK_DRIVER = "bridge";
  /**
   * The lifecycle hooks, and what one may carry: `privileged` only as `false`.
   */
  protected static readonly HOOKS = ["post_start", "pre_stop"];
  protected static readonly HOOK_KEYS = new Set([
    "command",
    "environment",
    "privileged",
    "user",
    "working_dir",
  ]);
  /**
   * What a service may write under each key that picks a namespace, beside
   * `service:<name>` where Compose resolves it to one of the stack's own. A
   * closed list, since Docker reads any other `network_mode` as the name of
   * a network: `crm-production_default` would put a staging container beside
   * production's database. `bridge` is left out on purpose: it is the network
   * every container outside a stack shares, standalone apps included.
   */
  protected static readonly NAMESPACES: Record<
    string,
    { values: string[]; service: boolean }
  > = {
    network_mode: { values: ["none"], service: true },
    pid: { values: [], service: true },
    ipc: { values: ["none", "private", "shareable"], service: true },
    userns_mode: { values: [], service: false },
    uts: { values: [], service: false },
    cgroup: { values: ["private"], service: false },
  };
  /**
   * Every reason Bay refuses this service, without its name in front.
   *
   * `written` adds keys the file writes and `service` no longer shows:
   * Compose folds some into others (`label_file` into `labels`).
   *
   * `uninterpolated` says the values are the file's own, before Compose
   * replaced its variables: one that holds a variable is not judged, since
   * only the machine knows what it becomes.
   */
  public static problems(
    service: Record<string, unknown>,
    options: { written?: string[]; uninterpolated?: boolean } = {},
  ): string[] {
    const out: string[] = [];
    const keys = [
      ...new Set([...(options.written ?? []), ...Object.keys(service)]),
    ];
    const isUnknown = (value: unknown) =>
      options.uninterpolated === true &&
      typeof value === "string" &&
      value.includes("$");

    for (const [key, message] of Object.entries(
      ComposeServiceRules.REFUSED_KEYS,
    )) {
      if (keys.includes(key)) out.push(message);
    }
    for (const key of ComposeServiceRules.unknownKeys(
      keys,
      ComposeServiceRules.SERVICE_KEYS,
    )) {
      if (!(key in ComposeServiceRules.REFUSED_KEYS)) {
        out.push(`${key} is not allowed: Bay does not know this key`);
      }
    }
    if (ComposeServiceRules.isTrue(service.privileged)) {
      out.push("privileged is not allowed on Bay");
    }
    for (const hook of ComposeServiceRules.HOOKS) {
      const entries = service[hook];
      for (const entry of Array.isArray(entries) ? entries : []) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
          continue;
        }
        if (ComposeServiceRules.isTrue(entry.privileged)) {
          out.push(`${hook}: privileged is not allowed on Bay`);
        }
        for (const key of ComposeServiceRules.unknownKeys(
          Object.keys(entry),
          ComposeServiceRules.HOOK_KEYS,
        )) {
          out.push(
            `${hook}: ${key} is not allowed: Bay does not know this key`,
          );
        }
      }
    }
    for (const [key, allowed] of Object.entries(
      ComposeServiceRules.NAMESPACES,
    )) {
      const v = service[key];
      if (v === undefined || v === null || v === "" || isUnknown(v)) continue;
      const value = typeof v === "string" ? v : JSON.stringify(v);
      if (allowed.values.includes(value)) continue;
      if (allowed.service && /^service:./.test(value)) continue;
      const accepted = [
        ...allowed.values,
        ...(allowed.service ? ["service:<name>"] : []),
      ];
      out.push(
        `${key}: ${value} is not allowed on Bay: ${
          accepted.length
            ? `only ${accepted.join(", ")} can be used`
            : "leave it out"
        }`,
      );
    }
    const reservations = ComposeServiceRules.map(
      ComposeServiceRules.map(
        ComposeServiceRules.map(service.deploy)?.resources,
      )?.reservations,
    );
    const devices = reservations?.devices;
    if (devices && !(Array.isArray(devices) && devices.length === 0)) {
      out.push(
        "deploy.resources.reservations.devices is not allowed: it hands the container a device of the host, as devices does",
      );
    }
    const logging = ComposeServiceRules.map(service.logging)?.driver;
    const logDriver =
      typeof logging === "string" ? logging : JSON.stringify(logging);
    if (
      logDriver &&
      !isUnknown(logDriver) &&
      !ComposeServiceRules.LOG_DRIVERS.includes(logDriver)
    ) {
      out.push(
        `logging: driver ${logDriver} is not allowed on Bay: only ${ComposeServiceRules.LOG_DRIVERS.join(", ")} can be used`,
      );
    }
    const from = service.volumes_from;
    for (const f of Array.isArray(from) ? from : []) {
      if (typeof f === "string" && f.startsWith("container:")) {
        out.push(
          `volumes_from: ${f} is not allowed: only a service of this stack can be named`,
        );
      }
    }
    return out;
  }

  /**
   * Every reason Bay refuses this top-level network for how it is driven,
   * without its name in front. `uninterpolated` as in {@link problems}.
   */
  public static networkProblems(
    network: Record<string, unknown>,
    options: { uninterpolated?: boolean } = {},
  ): string[] {
    const out: string[] = [];
    const driver =
      typeof network.driver === "string"
        ? network.driver
        : JSON.stringify(network.driver);
    if (
      driver &&
      driver !== ComposeServiceRules.NETWORK_DRIVER &&
      !(options.uninterpolated && driver.includes("$"))
    ) {
      out.push(
        `driver ${driver} is not allowed on Bay: only ${ComposeServiceRules.NETWORK_DRIVER} can be used`,
      );
    }
    const opts = network.driver_opts;
    if (opts && Object.keys(opts).length > 0) {
      out.push(
        "driver_opts is not allowed: they reach the host's own network interfaces",
      );
    }
    return out;
  }

  /**
   * The bundle paths mounted from inside another mounted path, each as a
   * whole message. A bind mount is writable, so the container holding the
   * outer one can replace the inner one with a link to `/`, and Docker follows
   * it the next time it starts the inner mount: the host's own files.
   *
   * `source` is relative to the bundle's root, which is the empty path. A
   * `secret` or a `config` read from a file is mounted as a bind mount is, so
   * it can be the inner path; `outer` is false for one.
   */
  public static nestedMounts(
    mounts: Array<{ owner: string; source: string; outer: boolean }>,
  ): string[] {
    const out = new Set<string>();
    for (const inner of mounts) {
      const around = mounts.find(
        (it) =>
          it.outer &&
          it.source !== inner.source &&
          (it.source === "" || inner.source.startsWith(`${it.source}/`)),
      );
      if (around) {
        out.add(
          `${inner.owner} ./${inner.source} is inside ./${around.source}, which is mounted too: a container could replace it with a link to the host's files. Mount one or the other`,
        );
      }
    }
    return [...out];
  }

  protected static map(value: unknown): Record<string, unknown> | undefined {
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  }

  /**
   * The keys of a service or a hook Bay does not know. An `x-` key is an
   * extension, which Compose itself ignores.
   */
  protected static unknownKeys(keys: string[], known: Set<string>): string[] {
    return keys.filter((key) => !known.has(key) && !key.startsWith("x-"));
  }

  /**
   * Compose reads YAML 1.1's other words for `true`, and a quoted one, as
   * `true`; a YAML 1.2 parser gives them as text.
   */
  protected static isTrue(value: unknown): boolean {
    return (
      value === true ||
      (typeof value === "string" && /^(true|yes|y|on)$/i.test(value))
    );
  }
}
