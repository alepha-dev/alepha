import { existsSync } from "node:fs";

import { DockerClient, dockerSocket } from "../../src/apps/DockerClient.ts";

/**
 * The Docker socket this machine's specs may use, or `undefined` when there
 * is none they can reach: no socket file, a tcp DOCKER_HOST, a daemon that
 * is down, or a socket this user may not open (outside the `docker` group).
 * A spec skips on `undefined` rather than failing every test and running on.
 */
export const reachableDocker = async (): Promise<string | undefined> => {
  let socket: string;
  try {
    socket = dockerSocket();
  } catch {
    return undefined;
  }
  if (!existsSync(socket)) return undefined;
  try {
    await new DockerClient(socket).request("GET", "/_ping", {
      timeoutMs: 3000,
    });
    return socket;
  } catch {
    return undefined;
  }
};
