import {
  type CommitQuest,
  type CommitReferenceInput,
  CommitReferenceRegistry,
  type CommitReferenceResult,
  auditResource,
} from "@lore/core/api";
import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository, type SQL, sql } from "alepha/orm";

import { type Quest, quests } from "../entities/quests.ts";
import { PlanAudits } from "./PlanAudits.ts";
import { QuestCommitTrailWriter } from "./QuestCommitTrailWriter.ts";
import { QuestResourceMapper } from "./QuestResourceMapper.ts";

/**
 * Plan's half of commit references (#Q3945): a pushed commit whose message
 * names `#Q<n>` of the project lands on that quest's commit trail, `by` the
 * pusher. Build calls it through the core registry after a push.
 *
 * **Idempotent by quest and sha prefix**: a commit is skipped when the quest
 * already carries it under any length, so a push of a commit
 * `quest_commit_add` already recorded as `1823ec399` adds nothing.
 */
export class PlanCommitReferences {
  /**
   * `#Q123`, as a word: not inside `#Q123abc` nor `x#Q123`.
   */
  public static readonly REFERENCE = /(?<![\w#])#Q(\d{1,9})\b/g;

  /**
   * How many characters of a sha the database compares: the shortest a trail
   * records (`questCommitSchema`), so a prefix either way shares them.
   */
  public static readonly SHORT = 7;

  /**
   * How many commits one statement asks about, so that the quests it answers
   * stay few. A blame, or the branches of a repository, can name thousands:
   * past {@link STATEMENTS} of them, each asks about more.
   */
  public static readonly ASKED = 500;

  /**
   * The most statements one lookup runs, under the `db.repeated-query` limit.
   */
  public static readonly STATEMENTS = 8;

  protected readonly registry = $inject(CommitReferenceRegistry);
  protected readonly audits = $inject(PlanAudits);
  protected readonly dt = $inject(DateTimeProvider);
  protected readonly quests = $repository(quests);
  protected readonly mapper = $inject(QuestResourceMapper);
  protected readonly trails = $inject(QuestCommitTrailWriter);

  constructor() {
    this.registry.register((input) => this.record(input));
    this.registry.registerReader((projectId, shas) =>
      this.questsFor(projectId, shas),
    );
  }

  /**
   * The quests whose trail holds each sha (#Q4136), by prefix either way
   * (a trail records 7 to 40 characters). The database answers only the
   * quests that share a sha's first characters (#Q6648), one statement for a
   * page of commits, and the exact match is made here.
   */
  protected async questsFor(
    projectId: number,
    shas: string[],
  ): Promise<Map<string, CommitQuest[]>> {
    const found = new Map<string, CommitQuest[]>(shas.map((sha) => [sha, []]));
    const asked = new Map<string, string[]>();
    for (const sha of found.keys()) {
      const short = this.shortOf(sha);
      asked.set(short, [...(asked.get(short) ?? []), sha]);
    }
    const shorts = [...asked.keys()];
    const size = Math.max(
      PlanCommitReferences.ASKED,
      Math.ceil(shorts.length / PlanCommitReferences.STATEMENTS),
    );
    for (let i = 0; i < shorts.length; i += size) {
      const rows = await this.quests.findMany({
        where: {
          and: [
            { projectId: { eq: projectId }, commits: { isNotNull: true } },
            this.holdsOneOf(shorts.slice(i, i + size)),
          ],
        },
        columns: [
          "shortId",
          "title",
          "commits",
          "acceptedAt",
          "completedAt",
          "landingAt",
          "reviewAt",
          "shelvedAt",
          "heldAt",
          "draftAt",
          "workedByJobId",
        ],
      });
      for (const quest of rows) {
        for (const commit of quest.commits ?? []) {
          const recorded = commit.sha.toLowerCase();
          for (const sha of asked.get(this.shortOf(recorded)) ?? []) {
            const wanted = sha.toLowerCase();
            if (!wanted.startsWith(recorded) && !recorded.startsWith(wanted)) {
              continue;
            }
            const list = found.get(sha)!;
            if (list.some((it) => it.number === quest.shortId)) continue;
            list.push({
              number: quest.shortId,
              title: quest.title,
              status: this.mapper.questStatus(quest),
              ...(quest.workedByJobId ? { jobId: quest.workedByJobId } : {}),
            });
          }
        }
      }
    }
    for (const list of found.values()) list.sort((a, b) => a.number - b.number);
    return found;
  }

  protected shortOf(sha: string): string {
    return sha.slice(0, PlanCommitReferences.SHORT).toLowerCase();
  }

  /**
   * One commit of the trail starts with one of `shorts`. They are bound as
   * one JSON value, whatever their number.
   */
  protected holdsOneOf(shorts: string[]): SQL {
    const trail = this.quests.table.commits;
    const list = JSON.stringify(shorts);
    const length = sql.raw(String(PlanCommitReferences.SHORT));
    if (this.quests.provider.dialect === "sqlite") {
      return sql`EXISTS (
        SELECT 1 FROM json_each(${trail}) AS it
        WHERE lower(substr(json_extract(it.value, '$.sha'), 1, ${length}))
          IN (SELECT value FROM json_each(${list}))
      )`;
    }
    // A trail written before the driver stopped encoding JSON twice is a
    // string that holds the array.
    return sql`EXISTS (
      SELECT 1 FROM jsonb_array_elements(
        CASE jsonb_typeof(${trail})
          WHEN 'array' THEN ${trail}
          WHEN 'string' THEN (${trail} #>> '{}')::jsonb
          ELSE '[]'::jsonb
        END
      ) AS it
      WHERE lower(left(it ->> 'sha', ${length}))
        IN (SELECT jsonb_array_elements_text(${list}::text::jsonb))
    )`;
  }

  protected async record(
    input: CommitReferenceInput,
  ): Promise<CommitReferenceResult> {
    const byQuest = new Map<number, Array<{ sha: string; message: string }>>();
    for (const commit of input.commits) {
      for (const number of this.references(commit.message)) {
        const list = byQuest.get(number) ?? [];
        list.push(commit);
        byQuest.set(number, list);
      }
    }
    if (byQuest.size === 0) return { quests: [], commits: 0 };

    const numbers = [...byQuest.keys()];
    const rows = await this.quests.findMany({
      where: {
        projectId: { eq: input.projectId },
        shortId: { inArray: numbers },
      },
    });

    const at = this.dt.nowISOString();
    const recorded: number[] = [];
    const trails = new Map<number, NonNullable<Quest["commits"]>>();
    const audits: Array<ReturnType<typeof auditResource>> = [];
    let added = 0;
    for (const quest of rows) {
      const trail = [...(quest.commits ?? [])];
      const known = trail.map((commit) => commit.sha.toLowerCase());
      const fresh: NonNullable<Quest["commits"]> = [];
      for (const commit of byQuest.get(quest.shortId) ?? []) {
        const sha = commit.sha.toLowerCase();
        const seen = known.some(
          (other) => other.startsWith(sha) || sha.startsWith(other),
        );
        if (seen) continue;
        known.push(sha);
        fresh.push({
          sha,
          message: this.subject(commit.message) || undefined,
          repo: input.repo,
          at,
          by: input.userId,
        });
      }
      if (fresh.length === 0) continue;
      trails.set(quest.id, [...trail, ...fresh]);
      audits.push(
        auditResource("quest", quest, { id: input.userId } as never, {
          shas: fresh.map((commit) => commit.sha),
          pushed: true,
        }),
      );
      recorded.push(quest.shortId);
      added += fresh.length;
    }
    // One statement each, however many quests the push names (#Q6696).
    await this.trails.save(trails);
    await this.audits.quest.logMany("commit", audits);
    return { quests: recorded.sort((a, b) => a - b), commits: added };
  }

  /**
   * The distinct quest numbers a message names.
   */
  public references(message: string): number[] {
    const found = new Set<number>();
    for (const match of message.matchAll(PlanCommitReferences.REFERENCE)) {
      found.add(Number(match[1]));
    }
    return [...found];
  }

  /**
   * The first line, capped at the trail's 500 characters.
   */
  protected subject(message: string): string {
    return PlanCommitReferences.subjectOf(message);
  }

  /**
   * What a quest's commit trail keeps of a commit message (#Q5159): its
   * first line, at most `max` characters, still naming every quest the
   * whole message names.
   *
   * The stored message is what live quests read a commit's owner from
   * (`PlanLiveQuestCommits`): a long subject ending in `(#Q1300)`, cut at
   * 500, named no quest, and #Q1300's own commit read as a late link; so
   * did a commit naming its quest in the body only. A reference the kept
   * text leaves out is appended after it, the text shortened (with an
   * ellipsis) to stay within `max`, and never cut inside a reference,
   * which would name another quest.
   */
  public static subjectOf(message: string, max = 500): string {
    const first = (message.split("\n", 1)[0] ?? "").trim();
    const named = (text: string) =>
      new Set(
        [...text.matchAll(PlanCommitReferences.REFERENCE)].map(
          (match) => `#Q${match[1]}`,
        ),
      );
    const all = [...named(message)];
    // The first `room` characters, never ending inside a reference: a
    // `#Q51` cut from `#Q5159` names quest 51.
    const head = (room: number) => {
      if (room >= first.length) return first;
      const cut = first.slice(0, room);
      return /^\d/.test(first.slice(room)) ? cut.replace(/#Q\d*$/, "") : cut;
    };
    let room = max;
    for (;;) {
      const kept = head(room);
      const present = named(kept);
      const missing = all.filter((ref) => !present.has(ref));
      const shortened = kept.length < first.length;
      const suffix = missing.length ? ` (${missing.join(", ")})` : "";
      const text = `${shortened ? `${kept.trimEnd()}…` : kept}${suffix}`;
      if (text.length <= max || room === 0) return text.slice(0, max);
      // Room for the ellipsis and the suffix, then look again: a shorter
      // head may drop another reference.
      room = Math.max(0, Math.min(room - 1, max - suffix.length - 1));
    }
  }
}
