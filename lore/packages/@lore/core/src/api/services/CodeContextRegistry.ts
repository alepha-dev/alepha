/**
 * What the Code pages say around a repository (#E257): the quests a commit
 * serves with their objectives, who owns a branch, which release a tag is,
 * and what runs where.
 *
 * Repositories are Build's, quests and releases Plan's, deployments Ship's,
 * and none may import another, so they meet here, on
 * {@link CommitReferenceRegistry}'s pattern: Plan and Ship each register the
 * readers they can answer, Build asks. A reader nobody registered answers
 * nothing, and the page leaves that part out: it never says "none".
 */
export class CodeContextRegistry {
  protected readonly sources: CodeContextSource[] = [];

  public register(source: CodeContextSource): void {
    this.sources.push(source);
  }

  public async quests(
    projectId: number,
    numbers: number[],
  ): Promise<CodeContextQuest[]> {
    if (numbers.length === 0) return [];
    return this.gather((it) => it.quests?.(projectId, numbers));
  }

  /**
   * The owner of each branch that has one, by the branch's name.
   */
  public async branches(
    projectId: number,
    names: string[],
  ): Promise<Map<string, CodeBranchOwner>> {
    if (names.length === 0) return new Map();
    const owners = await this.gather((it) => it.branches?.(projectId, names));
    return new Map(owners.map(({ branch, ...owner }) => [branch, owner]));
  }

  public async releases(projectId: number): Promise<CodeContextRelease[]> {
    return this.gather((it) => it.releases?.(projectId));
  }

  /**
   * What each deployed copy of the project runs. App names are Ship's,
   * behind `app:read`: the caller checks it first.
   */
  public async deployments(
    projectId: number,
  ): Promise<CodeContextDeployment[]> {
    return this.gather((it) => it.deployments?.(projectId));
  }

  protected async gather<T>(
    ask: (source: CodeContextSource) => Promise<T[]> | undefined,
  ): Promise<T[]> {
    const read = await Promise.all(
      this.sources.map(async (it) => (await ask(it)) ?? []),
    );
    return read.flat();
  }
}

export interface CodeContextSource {
  quests?: (
    projectId: number,
    numbers: number[],
  ) => Promise<CodeContextQuest[]>;
  branches?: (
    projectId: number,
    names: string[],
  ) => Promise<Array<CodeBranchOwner & { branch: string }>>;
  releases?: (projectId: number) => Promise<CodeContextRelease[]>;
  deployments?: (projectId: number) => Promise<CodeContextDeployment[]>;
}

export interface CodeContextQuest {
  number: number;
  title: string;
  status: string;
  objectives: Array<{ title: string; state: "open" | "done" | "waived" }>;
  /**
   * The shas on its commit trail, 7 to 40 characters each.
   */
  commits: string[];
  /**
   * The release the quest ships in, published or still open.
   */
  release?: { tag: string; released: boolean };
}

/**
 * What a branch is for: the quest or epic its name or its record gives, or
 * the quests a run worked on it.
 */
export interface CodeBranchOwner {
  kind: "quest" | "epic" | "run";
  /**
   * The quest's or the epic's number; absent for a run.
   */
  number?: number;
  title: string;
  status: string;
  /**
   * Nothing is left to do on it: the branch may go once it landed.
   */
  done: boolean;
  /**
   * An epic's or a run's quests.
   */
  progress?: { done: number; total: number };
}

export interface CodeContextRelease {
  tag: string;
  title: string;
  released: boolean;
}

export interface CodeContextDeployment {
  app: string;
  env: string;
  url?: string;
  commitSha: string;
  /**
   * The bytes hold changes the commit does not name.
   */
  dirty: boolean;
  /**
   * When it was deployed, ISO.
   */
  at: string;
}
