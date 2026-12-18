import {
  type PullRequestCarrierEpic,
  type PullRequestCarrierQuest,
  PullRequestCarrierRegistry,
  type PullRequestCarriers,
} from "@lore/core/api";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import { epics } from "../entities/epics.ts";
import { quests } from "../entities/quests.ts";
import { QuestResourceMapper } from "./QuestResourceMapper.ts";

/**
 * Plan's half of pull request carriers (#Q5445, #E225): answers which quests
 * and epics of a project reference each pull request URL, scanning both open
 * and completed records.
 */
export class PlanPullRequestCarriers {
  protected readonly registry = $inject(PullRequestCarrierRegistry);
  protected readonly quests = $repository(quests);
  protected readonly epics = $repository(epics);
  protected readonly mapper = $inject(QuestResourceMapper);

  constructor() {
    this.registry.registerReader((projectId, urls) =>
      this.carriersFor(projectId, urls),
    );
  }

  protected static canonicalKey(url: string): string {
    const trimmed = url.trim().replace(/\/+$/, "");
    try {
      const parsed = new URL(trimmed);
      if (/^\/[^/]+\/code\/[^/]+\/pulls\/\d+$/.test(parsed.pathname)) {
        return parsed.pathname.toLowerCase();
      }
      return `${parsed.origin}${parsed.pathname}`.toLowerCase();
    } catch {
      return trimmed.toLowerCase();
    }
  }

  protected async carriersFor(
    projectId: number,
    urls: string[],
  ): Promise<PullRequestCarriers[]> {
    const keyByUrl = new Map<string, string>();
    const wantedKeys = new Set<string>();
    for (const url of urls) {
      const key = PlanPullRequestCarriers.canonicalKey(url);
      keyByUrl.set(url, key);
      wantedKeys.add(key);
    }

    const [questRows, epicRows] = await Promise.all([
      this.quests.findMany({
        where: {
          projectId: { eq: projectId },
          pullRequests: { isNotNull: true },
        },
        columns: [
          "shortId",
          "title",
          "pullRequests",
          "acceptedAt",
          "completedAt",
          "landingAt",
          "shelvedAt",
          "heldAt",
          "draftAt",
        ],
      }),
      this.epics.findMany({
        where: {
          projectId: { eq: projectId },
          pullRequests: { isNotNull: true },
        },
        columns: ["number", "title", "status", "pullRequests"],
      }),
    ]);

    const questsByKey = new Map<string, PullRequestCarrierQuest[]>();
    for (const quest of questRows) {
      for (const pr of quest.pullRequests ?? []) {
        const key = PlanPullRequestCarriers.canonicalKey(pr.url);
        if (!wantedKeys.has(key)) continue;
        const list = questsByKey.get(key) ?? [];
        if (!list.some((it) => it.number === quest.shortId)) {
          list.push({
            number: quest.shortId,
            title: quest.title,
            status: this.mapper.questStatus(quest),
          });
        }
        questsByKey.set(key, list);
      }
    }

    const epicsByKey = new Map<string, PullRequestCarrierEpic[]>();
    for (const epic of epicRows) {
      for (const pr of epic.pullRequests ?? []) {
        const key = PlanPullRequestCarriers.canonicalKey(pr.url);
        if (!wantedKeys.has(key)) continue;
        const list = epicsByKey.get(key) ?? [];
        if (!list.some((it) => it.number === epic.number)) {
          list.push({
            number: epic.number,
            title: epic.title,
            status: epic.status,
          });
        }
        epicsByKey.set(key, list);
      }
    }

    for (const list of questsByKey.values()) {
      list.sort((a, b) => a.number - b.number);
    }
    for (const list of epicsByKey.values()) {
      list.sort((a, b) => a.number - b.number);
    }

    return urls.map((url) => {
      const key = keyByUrl.get(url) ?? "";
      return {
        url,
        quests: questsByKey.get(key) ?? [],
        epics: epicsByKey.get(key) ?? [],
      };
    });
  }
}
