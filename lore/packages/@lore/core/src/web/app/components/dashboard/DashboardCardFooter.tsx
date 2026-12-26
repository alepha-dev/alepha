import { cn, Skeleton } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";

import type { DashboardCardValue } from "../../../../api/schemas/dashboardCardValueSchema.ts";

export interface DashboardCardFooterProps {
  metric: string;
  value?: DashboardCardValue;
  className?: string;
}

/**
 * The line under the number.
 *
 * The resolver returns numbers and keys; every word here comes from the
 * locale. That split is why `detail` is a record: its keys are per metric,
 * documented on `dashboardCardValueSchema`, and read only here.
 *
 * The footers are not decoration. "oldest waiting 30 days" is the more
 * actionable half of a feedback count, and "312 occurrences" is what stops a
 * error count of 4 reading as calm.
 */
const DashboardCardFooter = (props: DashboardCardFooterProps) => {
  const { tr, l } = useI18n();

  if (!props.value) {
    return <Skeleton className="h-3.5 w-32" />;
  }

  if (!props.value.ok) {
    return (
      <div className="text-muted-foreground text-xs">
        {tr("dashboard.card.failed.hint")}
      </div>
    );
  }

  // ⚠️ Widened from `number | boolean` when `epicProgress` arrived: it puts an
  // epic's status and its conclusion date in the bag, both strings. Kept as a
  // union of the primitives the metrics actually write rather than `unknown`,
  // because `String(unknown)` is what `no-base-to-string` refuses - and it is
  // right to, since a bag that could hold an object would stringify one as
  // `[object Object]` in the middle of a sentence.
  const detail = props.value.detail as Record<
    string,
    number | boolean | string | null | undefined
  >;
  const line = (() => {
    // What quests cost (#Q5138): self-reported dollars apart, never in the
    // figure, and entries with no known dollars counted, never as $0.
    if (props.metric === "costPerQuest" || props.metric === "costByAgent") {
      const usd = (value: unknown) =>
        "$" +
        l(Number(value ?? 0), {
          number: { minimumFractionDigits: 2, maximumFractionDigits: 2 },
        });
      const parts = [
        props.metric === "costPerQuest"
          ? tr("dashboard.footer.cost.quests", {
              args: [usd(detail.totalUsd), String(detail.quests ?? 0)],
            })
          : tr("dashboard.footer.cost.total", { args: [usd(detail.totalUsd)] }),
      ];
      if (Number(detail.selfReportedUsd ?? 0) > 0) {
        parts.push(
          tr("dashboard.footer.cost.selfReported", {
            args: [usd(detail.selfReportedUsd)],
          }),
        );
      }
      if (Number(detail.unpriced ?? 0) > 0) {
        parts.push(
          tr("dashboard.footer.cost.unpriced", {
            args: [String(detail.unpriced)],
          }),
        );
      }
      return parts.join(" · ");
    }
    if (props.metric === "activeQuests") {
      return tr("dashboard.footer.questSplit", {
        args: [
          String(detail.inProgressCount ?? 0),
          String(detail.todoCount ?? 0),
        ],
      });
    }
    if (props.metric === "epicProgress") {
      // ⚠️ Status-dependent, reusing the Epics list's own readings rather
      // than inventing prose: a `draft` epic reports what is SPECIFIED and
      // that none of it is released, a `completed` one reports when it
      // completed, and a ready or in-progress one gets the ratio. See
      // `ProjectEpicsProgress`.
      if (detail.hidden) return tr("dashboard.footer.epic.hidden");
      // Before the ratio: a shelved epic's open quests are shelved and drop
      // out of the denominator, so "2 of 2 done" would read as finished.
      if (detail.status === "shelved") {
        return tr("dashboard.footer.epic.shelved", {
          args: [String(detail.completed ?? 0)],
        });
      }
      const denominator = Number(detail.denominator ?? 0);
      if (denominator === 0) return tr("dashboard.footer.epic.nothing");
      if (detail.status === "completed") {
        return detail.completedAt
          ? tr("dashboard.footer.epic.completed", {
              args: [l(String(detail.completedAt), { date: "ll" })],
            })
          : tr("dashboard.footer.epic.completedUndated");
      }
      if (detail.status === "draft") {
        return tr("dashboard.footer.epic.specified", {
          args: [String(detail.total ?? 0)],
        });
      }
      // ⚠️ Says the DENOMINATOR, not just the ratio. The Epics list draws its
      // tick bar over `total`, shelved included, so a reader comparing the
      // two finds numbers that do not match and has to be told which is
      // which. The docs page says it again.
      return tr("dashboard.footer.epic.done", {
        args: [String(detail.completed ?? 0), String(denominator)],
      });
    }
    if (props.metric === "releaseProgress") {
      // A draft release is counted here like an open one: neither is
      // published. `releases` has no status column because a status column would let a
      // row claim one thing while `releasedAt` says the other. A published
      // release is finished by definition, so the card reports the date
      // rather than a ratio nobody is going to move.
      if (detail.hidden) return tr("dashboard.footer.release.hidden");
      if (detail.published) {
        return detail.releasedAt
          ? tr("dashboard.footer.release.published", {
              args: [l(String(detail.releasedAt), { date: "ll" })],
            })
          : tr("dashboard.footer.release.publishedUndated");
      }
      const denominator = Number(detail.denominator ?? 0);
      if (denominator === 0) return tr("dashboard.footer.release.empty");
      // Every quest done and still open: waiting on a publish, not finished.
      if (detail.readyToPublish) {
        return tr("dashboard.footer.release.ready", {
          args: [String(denominator)],
        });
      }
      return tr("dashboard.footer.release.done", {
        args: [String(detail.completed ?? 0), String(denominator)],
      });
    }
    if (props.metric === "tagCompletion") {
      const total = Number(detail.total ?? 0);
      if (total === 0) return tr("dashboard.footer.tag.none");
      // ⚠️ Says the overlap out loud. A quest carrying two tags counts in
      // both, so these numbers do not partition the project - Reports carries
      // the same caveat under its heading, and one card on its own would hide
      // it entirely.
      return tr("dashboard.footer.tag.done", {
        args: [String(detail.completed ?? 0), String(total)],
      });
    }
    if (props.metric === "heldQuests") {
      // Says what the number is made OF, which for this card means the
      // denominator it is a subset of: the same open count the Active Quests
      // card shows, from the same `OpenQuestScope`. "3 of 12 open" is what
      // makes the containment checkable rather than asserted.
      const open = Number(detail.open ?? 0);
      if (props.value?.value === 0) return tr("dashboard.footer.held.none");
      return tr(
        open === 1 ? "dashboard.footer.held.one" : "dashboard.footer.held",
        {
          args: [String(open)],
        },
      );
    }
    if (props.metric === "openErrors") {
      const apps = Number(detail.apps ?? 0);
      return tr(
        apps === 1 ? "dashboard.footer.errors.one" : "dashboard.footer.errors",
        {
          args: [String(detail.occurrences ?? 0), String(apps)],
        },
      );
    }
    if (props.metric === "untriagedFeedback") {
      if (props.value?.value === 0) return tr("dashboard.footer.feedback.none");
      const days = Number(detail.oldestWaitingDays ?? 0);
      if (days === 0) return tr("dashboard.footer.feedback.today");
      return tr(
        days === 1
          ? "dashboard.footer.feedback.oneDay"
          : "dashboard.footer.feedback.days",
        { args: [String(days)] },
      );
    }
    if (props.metric === "uniqueVisitors") {
      if (detail.noBeaconApp) return tr("dashboard.footer.noBeacon");
      const delta = props.value?.delta;
      // Absent is not zero: the previous day was empty, so there is no
      // honest percentage to show and the card says so rather than
      // inventing `+100%`.
      if (delta === undefined) return tr("dashboard.footer.visitors.noCompare");
      if (delta === 0) {
        return tr("dashboard.footer.visitors.flat", {
          args: [String(detail.days ?? "")],
        });
      }
      return tr("dashboard.footer.visitors.delta", {
        args: [`${delta > 0 ? "+" : ""}${delta}`, String(detail.days ?? "")],
      });
    }
    if (props.metric === "releaseOutlook") {
      const done = tr("dashboard.footer.releaseOutlook", {
        args: [
          String(detail.tag ?? ""),
          String(detail.completed ?? 0),
          String(detail.total ?? 0),
        ],
      });
      if (detail.readyToPublish) {
        return `${done}. ${tr("dashboard.footer.releaseOutlook.ready")}`;
      }
      if (detail.daysLeft === undefined || detail.daysLeft === null) {
        return done;
      }
      return `${done}. ${tr("dashboard.footer.releaseOutlook.pace", {
        args: [
          String(detail.daysLeft),
          l(Number(detail.neededPerDay ?? 0)),
          l(Number(detail.doingPerDay ?? 0)),
        ],
      })}`;
    }
    if (props.metric === "webVitals") {
      // The pills say the range; the footer says over what, and when a
      // metric had too few samples to be rated (#Q4521).
      const rated = Number(detail.rated ?? 3);
      return rated < 3
        ? tr("dashboard.footer.webVitals.few", {
            args: [String(detail.days ?? ""), String(rated)],
          })
        : tr("dashboard.footer.webVitals", {
            args: [String(detail.days ?? "")],
          });
    }
    if (props.metric === "appHealth") {
      return tr("dashboard.footer.appHealth", {
        args: [String(props.value?.value ?? 0), String(detail.copies ?? 0)],
      });
    }
    if (props.metric === "errorTrend") {
      return tr("dashboard.footer.errorTrend", {
        args: [
          String(props.value?.value ?? 0),
          String(detail.deployments ?? 0),
        ],
      });
    }
    if (props.metric.startsWith("quality.")) {
      return tr("dashboard.footer.qualityDay", {
        args: [String(detail.branch ?? "main"), String(detail.day ?? "")],
      });
    }
    if (props.metric === "qualityTrend") {
      return tr("dashboard.footer.qualityTrend", {
        args: [String(detail.testsPassed ?? 0), String(detail.testsTotal ?? 0)],
      });
    }
    if (props.metric === "recentlyShipped") {
      const shipped = Number(props.value?.value ?? 0);
      return tr(
        shipped === 1
          ? "dashboard.footer.recentlyShipped.one"
          : "dashboard.footer.recentlyShipped",
        { args: [String(shipped)] },
      );
    }
    if (props.metric === "burnup") {
      return tr("dashboard.footer.burnup", {
        args: [String(props.value?.value ?? 0), String(detail.created ?? 0)],
      });
    }
    if (props.metric === "completedPerWeek") {
      return tr("dashboard.footer.completedPerWeek");
    }
    if (props.metric === "completedThisWeek") {
      return tr("dashboard.footer.completedThisWeek", {
        args: [String(detail.lastWeek ?? 0)],
      });
    }
    if (props.metric === "cycleTime") return tr("dashboard.footer.cycleTime");
    // Plan's Requirements cards (#E153, #Q3775).
    if (props.metric === "requirementCoverage") {
      return tr("dashboard.footer.requirementCoverage", {
        args: [String(detail.verified ?? 0), String(detail.total ?? 0)],
      });
    }
    if (props.metric === "releaseReadiness") {
      return tr(
        detail.failing
          ? "dashboard.footer.releaseReadiness.failing"
          : "dashboard.footer.releaseReadiness",
        {
          args: [
            String(detail.mustVerified ?? 0),
            String(detail.mustTotal ?? 0),
            String(detail.shouldVerified ?? 0),
            String(detail.shouldTotal ?? 0),
            String(detail.failing ?? ""),
          ],
        },
      );
    }
    if (props.metric === "useCaseHealth") {
      return tr("dashboard.footer.useCaseHealth", {
        args: [
          String(detail.passed ?? 0),
          String(detail.total ?? 0),
          String(detail.stale ?? 0),
        ],
      });
    }
    if (props.metric === "requirementCoverageTrend") {
      return tr("dashboard.footer.requirementCoverageTrend", {
        args: [String(detail.covered ?? 0)],
      });
    }
    if (props.metric === "boardColumns") {
      return tr("dashboard.footer.boardColumns", {
        args: [String(props.value?.value ?? 0)],
      });
    }
    return "";
  })();

  if (!line) {
    return null;
  }

  return (
    <div
      className={cn("text-muted-foreground shrink-0 text-xs", props.className)}
    >
      {line}
    </div>
  );
};

export default DashboardCardFooter;
