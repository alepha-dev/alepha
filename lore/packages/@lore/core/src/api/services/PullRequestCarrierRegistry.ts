import { AlephaError } from "alepha";

/**
 * Quests and epics carrying a pull request URL (#Q5445, #E225): Build's PR
 * list and PR detail rail ask which quests and epics link to a pull request,
 * without `@lore/build` importing `@lore/plan`.
 *
 * Plan registers the reader at boot (`PlanPullRequestCarriers`), scanning all
 * quests and epics of the project (open and completed alike). Without Plan,
 * every URL answers empty lists.
 */
export class PullRequestCarrierRegistry {
  protected reader?: PullRequestCarrierReader;

  public registerReader(reader: PullRequestCarrierReader): void {
    if (this.reader) {
      throw new AlephaError(
        "A pull request carrier reader is already registered",
      );
    }
    this.reader = reader;
  }

  public async carriersFor(
    projectId: number,
    urls: string[],
  ): Promise<PullRequestCarriers[]> {
    if (!this.reader || urls.length === 0) {
      return urls.map((url) => ({ url, quests: [], epics: [] }));
    }
    return this.reader(projectId, urls);
  }
}

export interface PullRequestCarrierQuest {
  number: number;
  title: string;
  status: string;
}

export interface PullRequestCarrierEpic {
  number: number;
  title: string;
  status: string;
}

export interface PullRequestCarriers {
  url: string;
  quests: PullRequestCarrierQuest[];
  epics: PullRequestCarrierEpic[];
}

export type PullRequestCarrierReader = (
  projectId: number,
  urls: string[],
) => Promise<PullRequestCarriers[]>;
