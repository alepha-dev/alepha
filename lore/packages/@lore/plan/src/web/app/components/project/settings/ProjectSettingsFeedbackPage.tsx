import { Button, useDialog, useToast } from "@alepha/ui";
import { SettingsRow, SettingsSection } from "@alepha/ui/settings";
import { currentProjectAtom, useRank } from "@lore/core/web";
import { useAction, useClient, useQuery, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { UserX } from "lucide-react";

import type { FeedbackController } from "../../../../../api/controllers/FeedbackController.ts";
import type { TrustedReporterResource } from "../../../../../api/schemas/trustedReporterResourceSchema.ts";

/**
 * The Feedback section of Quests > Feedback (#Q4725): the reporters the project trusts, trusted from
 * an item's `...` menu in the inbox, and the place a member withdraws one.
 * Withdrawing changes what the reporter sends next: the items already
 * trusted stay trusted. Both the list and the withdraw need
 * `feedback:triage`, and the withdraw a signed-in session.
 */
const ProjectSettingsFeedbackPage = () => {
  const { tr, l } = useI18n();
  const [project] = useStore(currentProjectAtom);
  const { can } = useRank();
  const feedbackApi = useClient<FeedbackController>();
  const toaster = useToast();
  const dialog = useDialog();
  const key = ["feedback-trusted-reporters", project?.id];
  const allowed = can("feedback:triage");

  const query = useQuery(
    {
      key,
      enabled: !!project?.id && allowed,
      handler: () =>
        feedbackApi.listTrustedReporters({
          params: { projectId: project?.id as number },
        }),
    },
    [feedbackApi, project?.id, allowed],
  );

  const withdraw = useAction<[reporter: TrustedReporterResource], void>(
    {
      handler: async (_context, reporter) => {
        if (!project) return;
        const name = nameOf(reporter, tr("feedback.trust.reporter.someone"));
        const confirmed = await dialog.confirm({
          title: tr("feedback.trustedReporters.withdrawTitle", {
            args: [name],
          }),
          description: tr("feedback.trustedReporters.withdrawConfirm"),
          confirmLabel: tr("feedback.trustedReporters.withdraw"),
          destructive: true,
        });
        if (!confirmed) return;
        await feedbackApi.untrustReporter({
          params: { projectId: project.id, userId: reporter.userId },
        });
        toaster.show(
          tr("feedback.trustedReporters.withdrawn", { args: [name] }),
          "success",
        );
      },
      invalidates: [key],
    },
    [feedbackApi, project?.id, dialog, toaster, tr],
  );

  if (!project) return null;

  const reporters = query.data ?? [];

  return (
    <div data-testid="trusted-reporters">
      <SettingsSection id="feedback" title={tr("project.menu.feedback")}>
        <SettingsRow
          label={tr("feedback.trustedReporters.title")}
          description={tr("feedback.trustedReporters.description")}
        >
          {!allowed ? (
            <span className="text-muted-foreground text-sm">
              {tr("feedback.trustedReporters.forbidden")}
            </span>
          ) : reporters.length === 0 ? (
            <span className="text-muted-foreground text-sm">
              {query.loading
                ? tr("feedback.trustedReporters.loading")
                : tr("feedback.trustedReporters.empty")}
            </span>
          ) : null}
        </SettingsRow>
        {allowed &&
          reporters.map((reporter) => (
            <SettingsRow
              key={reporter.userId}
              label={
                <span data-testid="trusted-reporter">
                  {nameOf(reporter, tr("feedback.trust.reporter.someone"))}
                </span>
              }
              description={tr("feedback.trustedReporters.since", {
                args: [
                  reporter.trustedBy?.name || tr("feedback.trusted.someone"),
                  l(reporter.trustedAt, { date: "ll" }),
                ],
              })}
            >
              <Button
                variant="outlined"
                size="sm"
                loading={withdraw.loading}
                onClick={() => void withdraw.run(reporter)}
                data-testid="trusted-reporter-withdraw"
              >
                <UserX className="size-4" />
                {tr("feedback.trustedReporters.withdraw")}
              </Button>
            </SettingsRow>
          ))}
      </SettingsSection>
    </div>
  );
};

export default ProjectSettingsFeedbackPage;

/**
 * A trusted reporter's name, then their username, then the page's fallback.
 */
const nameOf = (reporter: TrustedReporterResource, fallback: string) =>
  reporter.name || reporter.username || fallback;
