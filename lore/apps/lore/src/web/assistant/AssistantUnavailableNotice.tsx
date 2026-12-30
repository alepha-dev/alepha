import type { BotUnavailable } from "@lore/chat/schemas";
import { canInProject, currentProjectAtom } from "@lore/core/web";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link, useRouter } from "alepha/react/router";
import { AlertTriangle } from "lucide-react";

export interface AssistantUnavailableNoticeProps {
  unavailable: BotUnavailable;
  /**
   * The bot's key: `lore`, or a project bot's id.
   */
  bot: string;
}

/**
 * Why the bot cannot answer now (#Q6607), above its message box, with the
 * settings page that solves it, or whom to ask for a member who cannot open
 * it.
 */
const AssistantUnavailableNotice = (props: AssistantUnavailableNoticeProps) => {
  const { tr } = useI18n();
  const [project] = useStore(currentProjectAtom);
  // The settings pages are routes of other modules.
  const router = useRouter<any>();
  if (!project) return null;

  const { code, reason } = props.unavailable;
  const settings =
    code === "no_account" || code === "account_revoked"
      ? ({
          route: "projectSettingsAccounts",
          requires: "account:read",
          label: tr("assistant.unavailable.accounts"),
        } as const)
      : code === "no_host" ||
          code === "host_offline" ||
          code === "bay_needs_upgrade" ||
          code === "agent_missing_on_host" ||
          code === "agent_signed_out"
        ? ({
            route: "projectSettingsMachines",
            requires: "machine:read",
            label: tr("assistant.unavailable.machines"),
          } as const)
        : ({
            route: "projectSettingsBot",
            requires: "bot:manage",
            label: tr("assistant.unavailable.bot"),
          } as const);

  return (
    <div
      data-testid="assistant-unavailable"
      data-code={code}
      role="status"
      className="flex items-start gap-2 px-1 text-sm"
    >
      <AlertTriangle
        aria-hidden="true"
        className="text-warning mt-0.5 size-4 shrink-0"
      />
      <p className="min-w-0">
        {reason}{" "}
        {canInProject(project, settings.requires) ? (
          <Link
            href={router.path(settings.route, {
              params: { projectSlug: project.slug, botId: props.bot },
            })}
            data-testid="assistant-unavailable-settings"
            className="text-primary whitespace-nowrap hover:underline"
          >
            {settings.label}
          </Link>
        ) : (
          tr("assistant.unavailable.ask")
        )}
      </p>
    </div>
  );
};

export default AssistantUnavailableNotice;
