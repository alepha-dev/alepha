import { projectFixture, virtualClientFake } from "@lore/core/testing";
import { currentProjectAtom } from "@lore/core/web";
import { Alepha } from "alepha";
import { AlephaDateTime, DateTimeProvider } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaReact } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { HttpError } from "alepha/server";
import { LinkProvider } from "alepha/server/links";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, describe, it, vi } from "vitest";

import {
  type EpicResource,
  epicResourceSchema,
} from "../src/api/schemas/epicResourceSchema.ts";
import { WorkRouter } from "../src/web/app/WorkRouter.ts";

/**
 * The server: answers `getEpicByNumber` with the statuses queued in
 * `failures`, one per call, then with the epic.
 */
class FakeEpicLinkProvider extends LinkProvider {
  public calls = 0;
  public failures: number[] = [];
  public epic!: EpicResource;

  override client(): any {
    return virtualClientFake({
      getEpicByNumber: async () => {
        this.calls += 1;
        const status = this.failures.shift();
        if (status) {
          throw new HttpError({ status }, { message: `status ${status}` });
        }
        return this.epic;
      },
    });
  }
}

type EpicLoader = (ctx: {
  params: { epicNumber: number };
}) => Promise<{ epic: EpicResource }>;

/**
 * A slow D1 read on the epic page's loader (a `DB_TIMEOUT`, which answers
 * 503) replaced the whole page with "Something went wrong" (#Q5147): the
 * loader now tries the read again on a timeout, and still fails at once on
 * anything else.
 */
describe("WorkRouter epic loader retry", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const setup = async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaFake)
      .with({ provide: LinkProvider, use: FakeEpicLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    const router = alepha.inject(WorkRouter);
    const server = alepha.inject(FakeEpicLinkProvider);
    await alepha.start();
    alepha.store.set(currentProjectAtom, projectFixture({ id: 1 }));
    server.epic = {
      ...alepha.inject(FakeProvider).generate(epicResourceSchema),
      number: 5,
      projectId: 1,
      title: "Epic 5",
    };
    const dateTime = alepha.inject(DateTimeProvider);
    dateTime.pause();
    const loader = router.projectEpic.options.loader as EpicLoader;
    return { loader, server, dateTime };
  };

  it("retries a 503 and a 504, then renders the epic", async ({ expect }) => {
    const { loader, server, dateTime } = await setup();
    server.failures = [503, 504];

    const pending = loader({ params: { epicNumber: 5 } });
    await vi.waitFor(() => expect(server.calls).toBe(1));
    await dateTime.travel([2, "seconds"]);
    await vi.waitFor(() => expect(server.calls).toBe(2));
    await dateTime.travel([3, "seconds"]);

    const { epic } = await pending;
    expect(epic.title).toBe("Epic 5");
    expect(server.calls).toBe(3);
  });

  it("gives up after two retries", async ({ expect }) => {
    const { loader, server, dateTime } = await setup();
    server.failures = [503, 503, 503];

    const pending = loader({ params: { epicNumber: 5 } });
    const settled = pending.catch((error: unknown) => error);
    await vi.waitFor(() => expect(server.calls).toBe(1));
    await dateTime.travel([2, "seconds"]);
    await vi.waitFor(() => expect(server.calls).toBe(2));
    await dateTime.travel([3, "seconds"]);

    const error = await settled;
    expect((error as HttpError).status).toBe(503);
    expect(server.calls).toBe(3);
  });

  it("fails at once on a 404 or a 500", async ({ expect }) => {
    const { loader, server } = await setup();
    for (const status of [404, 500]) {
      server.calls = 0;
      server.failures = [status];
      const error = await loader({ params: { epicNumber: 5 } }).catch(
        (e: unknown) => e,
      );
      expect((error as HttpError).status).toBe(status);
      expect(server.calls).toBe(1);
    }
  });
});
