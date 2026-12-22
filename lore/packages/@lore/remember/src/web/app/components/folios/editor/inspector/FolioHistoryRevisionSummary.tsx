import { BotAvatar, ProjectAuthor } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { User } from "lucide-react";

import type { HistoryRevision } from "./FolioHistoryTab.tsx";

export interface FolioHistoryRevisionSummaryProps {
  revision: HistoryRevision;
}

/**
 * What one revision changed, shown when its row is expanded (#Q3023).
 *
 * The questions it actually has to answer are "who touched this" and "how
 * much moved", and both fit on one line each. The snapshots are still
 * fetched (`folio_history` serves them to agents) and reverting still
 * works from the row menu - what is gone is drawing them.
 *
 * ⚠️ No new i18n keys, deliberately. Every row here is a name, a signed
 * number or an arrow between two values, all of which read the same in
 * every locale. A key-value list would have needed a label per row in
 * both catalogues to say things the values already say.
 */
const FolioHistoryRevisionSummary = (
  props: FolioHistoryRevisionSummaryProps,
) => {
  const { tr } = useI18n();
  const r = props.revision;
  const changed = r.linesAdded > 0 || r.linesRemoved > 0;

  return (
    <dl className="flex flex-col gap-2 text-xs">
      <div className="flex items-center gap-2">
        <dt className="sr-only">{tr("folios.history.action.edit")}</dt>
        <dd className="flex min-w-0 items-center gap-2">
          {r.bot ? (
            <BotAvatar
              name={r.bot.name}
              sprite={r.bot.sprite}
              className="size-5 shrink-0"
            />
          ) : r.byAvatarUrl ? (
            <img
              src={r.byAvatarUrl}
              alt=""
              className="size-5 shrink-0 rounded-full object-cover"
            />
          ) : (
            <span className="bg-muted text-muted-foreground flex size-5 shrink-0 items-center justify-center rounded-full">
              <User className="size-3" />
            </span>
          )}
          {/* A revision outlives its author: `byUserId` is `set null` on
                user deletion so the content survives the account. Reusing
                the string the feedback threads already show for the same
                situation rather than minting a second one. */}
          <ProjectAuthor
            name={r.byUsername ?? tr("feedback.thread.unknownAuthor")}
            bot={r.bot}
            className="truncate font-medium"
          />
        </dd>
      </div>

      {changed && (
        <div className="flex items-center gap-2">
          <dt className="sr-only">Lines</dt>
          <dd className="flex items-center gap-2 font-mono">
            <span className="text-emerald-600 dark:text-emerald-400">
              +{r.linesAdded}
            </span>
            <span className="text-danger-text">−{r.linesRemoved}</span>
            <span className="text-muted-foreground/70">
              {r.wordsBefore} → {r.words}
            </span>
          </dd>
        </div>
      )}

      {r.previousTitle !== undefined && (
        <div className="flex min-w-0 items-start gap-2">
          <dt className="sr-only">{tr("folios.history.action.rename")}</dt>
          <dd className="text-muted-foreground min-w-0 truncate">
            <span className="line-through">{r.previousTitle}</span>
            <span className="mx-1.5">→</span>
            <span className="text-foreground">{r.titleSnapshot}</span>
          </dd>
        </div>
      )}

      {/* A revision that moved no lines and no title changed the summary,
          which is the only other field `decideRevisionAction` records.
          Saying so beats an empty panel that looks broken. */}
      {!changed && r.previousTitle === undefined && (
        <div className="text-muted-foreground/70">
          {r.words} · {tr("folios.history.action.edit")}
        </div>
      )}
    </dl>
  );
};

export default FolioHistoryRevisionSummary;
