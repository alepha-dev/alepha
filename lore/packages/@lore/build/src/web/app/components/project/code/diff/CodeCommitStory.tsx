import { cn, TimeAgo } from "@alepha/ui";
import { BotAvatar, type I18n, InspectorSection } from "@lore/core/web";
import type { Infer } from "alepha";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import {
  ChevronRight,
  Circle,
  CircleCheck,
  CircleSlash,
  Rocket,
  Tag,
} from "lucide-react";
import type { ReactNode } from "react";

import type { CodeCommitContext } from "../../../../../../api/schemas/codeCommitContextSchema.ts";
import type { codeCommitDetailSchema } from "../../../../../../api/schemas/codeCommitDetailSchema.ts";
import CodeQuestStatus from "../parts/CodeQuestStatus.tsx";
import CodeVerifyIcon from "../parts/CodeVerifyIcon.tsx";
import { commitSubject } from "../parts/commitSubject.ts";

export interface CodeCommitStoryProps {
  projectSlug: string;
  commit: Infer<typeof codeCommitDetailSchema>;
  /**
   * Absent while it is read; the commit's own quests are drawn meanwhile.
   */
  context?: CodeCommitContext;
}

/**
 * Why a commit is there and where it is now: its quest with its objectives,
 * the session that wrote it, Verify, the copies that run it, its release, and
 * the quest's other commits.
 */
const CodeCommitStory = (props: CodeCommitStoryProps) => {
  const { tr, l } = useI18n<I18n, "en">();
  const { context, projectSlug } = props;
  const quests =
    context?.quests ??
    props.commit.quests.map((it) => ({ ...it, objectives: [] }));
  const session = context?.session;
  const minutes =
    session?.startedAt && session.endedAt
      ? Math.max(
          1,
          Math.round(
            (Date.parse(session.endedAt) - Date.parse(session.startedAt)) /
              60_000,
          ),
        )
      : undefined;
  const verify = context?.verify?.state;

  const place = (
    key: string,
    icon: ReactNode,
    name: string,
    said: ReactNode,
  ) => (
    <div key={key} className="flex min-w-0 items-center gap-2">
      {icon}
      <dt className="min-w-0 truncate">{name}</dt>
      <dd className="text-muted-foreground ms-auto shrink-0">{said}</dd>
    </div>
  );
  const out = (href: string | undefined, text: string) =>
    href ? (
      <a
        href={href}
        className="hover:text-foreground hover:underline"
        {...(/^https?:/.test(href)
          ? { target: "_blank", rel: "noreferrer" }
          : {})}
      >
        {text}
      </a>
    ) : (
      text
    );

  return (
    <>
      {quests.map((quest, index) => (
        <InspectorSection
          key={quest.number}
          separator={index > 0}
          title={
            <span className="flex items-center gap-2">
              <CodeQuestStatus status={quest.status} />
              {tr("code.commit.quest", { args: [String(quest.number)] })}
            </span>
          }
          action={
            <Link
              href={`/${projectSlug}/quests/${quest.number}`}
              className="text-muted-foreground hover:text-foreground text-xs"
              aria-label={`#Q${quest.number} ${quest.title}`}
            >
              {tr("code.commit.open")}
            </Link>
          }
        >
          <p className="text-sm leading-snug font-medium">{quest.title}</p>
          {quest.objectives.length > 0 && (
            <ul className="mt-3 flex flex-col gap-2 text-[13px] leading-[18px]">
              {quest.objectives.map((it) => {
                const Icon =
                  it.state === "done"
                    ? CircleCheck
                    : it.state === "waived"
                      ? CircleSlash
                      : Circle;
                return (
                  <li key={it.title} className="flex gap-2">
                    <Icon
                      role="img"
                      aria-label={tr(`code.objective.${it.state}`)}
                      className={cn(
                        "mt-px size-4 shrink-0",
                        it.state === "done"
                          ? "text-success"
                          : "text-muted-foreground",
                      )}
                    />
                    {it.title}
                  </li>
                );
              })}
            </ul>
          )}
        </InspectorSection>
      ))}
      {session && (
        <InspectorSection
          separator={quests.length > 0}
          title={tr("code.commit.session")}
        >
          <Link
            href={`/${projectSlug}/jobs/${session.jobId}`}
            data-testid="code-commit-session"
            className="hover:bg-hover-weak -mx-2 flex items-center gap-2.5 rounded-lg px-2 py-1.5"
          >
            <BotAvatar
              name={context.bot?.name ?? "Lore"}
              sprite={context.bot?.sprite}
              className="size-[18px]"
            />
            <span className="min-w-0 flex-1 truncate text-[13px]">
              {[
                session.turns !== undefined &&
                  tr("code.commit.turns", { args: [l(session.turns)] }),
                minutes !== undefined &&
                  tr("code.commit.minutes", { args: [l(minutes)] }),
              ]
                .filter(Boolean)
                .join(", ") ||
                (context.bot?.name ?? "Lore")}
            </span>
            <ChevronRight
              aria-hidden
              className="text-muted-foreground size-4"
            />
          </Link>
        </InspectorSection>
      )}
      {context && (
        <InspectorSection
          separator={quests.length > 0 || Boolean(session)}
          title={tr("code.commit.where")}
        >
          <dl
            className="flex flex-col gap-2 text-[13px]"
            data-testid="code-commit-where"
          >
            {place(
              "verify",
              <CodeVerifyIcon state={verify} />,
              "Verify",
              out(
                context.verify?.targetUrl,
                tr(
                  verify ? `code.commit.verify.${verify}` : "code.verify.none",
                ),
              ),
            )}
            {context.live.map((it) =>
              place(
                `${it.app} ${it.env}`,
                <Rocket
                  aria-hidden
                  className="size-4 shrink-0 text-[var(--fi-green)]"
                />,
                `${it.app} ${it.env}`,
                out(it.url, tr("code.commit.live")),
              ),
            )}
            {context.release &&
              place(
                "release",
                <Tag
                  aria-hidden
                  className="size-4 shrink-0 text-[var(--fi-amber)]"
                />,
                tr("code.commit.release"),
                context.release.tagged ? (
                  <Link
                    href={`/${projectSlug}/code/tags`}
                    className="hover:text-foreground hover:underline"
                  >
                    {context.release.name}
                  </Link>
                ) : (
                  tr("code.commit.release.open", {
                    args: [context.release.name],
                  })
                ),
              )}
          </dl>
        </InspectorSection>
      )}
      {context && context.sameQuest.length > 0 && (
        <InspectorSection separator title={tr("code.commit.sameQuest")}>
          <ul className="-mx-2">
            {context.sameQuest.map((it) => (
              <li key={it.sha}>
                <Link
                  href={`/${projectSlug}/code/commit/${it.sha}`}
                  className="hover:bg-hover-weak flex items-center gap-2 rounded-lg px-2 py-1.5 text-[13px]"
                >
                  <span className="line-clamp-2 min-w-0 flex-1">
                    {commitSubject(it.subject).text}
                  </span>
                  <TimeAgo
                    compact
                    value={it.committedAt * 1000}
                    className="text-muted-foreground text-[11px]"
                  />
                </Link>
              </li>
            ))}
          </ul>
        </InspectorSection>
      )}
    </>
  );
};

export default CodeCommitStory;
