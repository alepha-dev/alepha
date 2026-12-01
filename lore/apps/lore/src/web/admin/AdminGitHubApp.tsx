import { Badge, Button, TimeAgo } from "@alepha/ui";
import {
  SettingsDangerSection,
  SettingsRow,
  SettingsSection,
} from "@alepha/ui/settings";
import type { GitHubAppStatus } from "@lore/core/schemas";
import { Download, ExternalLink } from "lucide-react";

export interface AdminGitHubAppProps {
  app: GitHubAppStatus;
  onRemove: () => void;
  /**
   * The forget is running: its button shows it and takes no second click.
   */
  removing?: boolean;
}

/**
 * The configured App as settings rows (#Q4661): identity, links and the
 * webhook's reachability, then "Forget this App" in a danger section of its
 * own, apart from the harmless rows above it.
 */
const AdminGitHubApp = (props: AdminGitHubAppProps) => {
  const app = props.app;
  return (
    <div className="flex flex-col gap-6" data-testid="admin-github-app">
      <SettingsSection
        title={
          <span className="flex items-center gap-2">
            {app.name ?? app.slug}
            <Badge variant="tint" tone="neutral">
              {app.source === "environment" ? "Environment" : "Stored"}
            </Badge>
          </span>
        }
        description="This Lore's GitHub App. No secret is ever shown."
      >
        <SettingsRow label="Slug">
          {app.htmlUrl ? (
            <a
              href={app.htmlUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-sm underline"
            >
              {app.slug}
              <ExternalLink className="size-3" />
            </a>
          ) : (
            <span className="text-sm">{app.slug}</span>
          )}
        </SettingsRow>
        <SettingsRow label="App id">
          <span className="text-sm">{app.appId}</span>
        </SettingsRow>
        {app.ownerLogin && (
          <SettingsRow label="Owner">
            <span className="text-sm">{app.ownerLogin}</span>
          </SettingsRow>
        )}
        <SettingsRow
          label="Install link"
          description={
            app.installUrl && (
              <a
                href={app.installUrl}
                target="_blank"
                rel="noreferrer"
                className="break-all underline"
                data-testid="admin-github-install"
              >
                {app.installUrl}
              </a>
            )
          }
        />
        <SettingsRow
          label="Logo"
          description="GitHub takes an App's logo in its settings, under Display information: Lore cannot set it."
        >
          <span
            className="flex flex-wrap gap-x-4 gap-y-1 text-sm"
            data-testid="admin-github-logo"
          >
            {app.settingsUrl && (
              <a
                href={app.settingsUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 underline"
                data-testid="admin-github-settings"
              >
                The App's settings
                <ExternalLink className="size-3" />
              </a>
            )}
            <a
              href="/logo-512x512.png"
              download="lore-logo.png"
              className="inline-flex items-center gap-1 underline"
              data-testid="admin-github-logo-download"
            >
              Lore's logo
              <Download className="size-3" />
            </a>
          </span>
        </SettingsRow>
        <SettingsRow
          label="Webhook"
          description={
            <span className="break-all">
              {app.webhookUrl ?? "PUBLIC_URL is not set"}
            </span>
          }
        >
          <span data-testid="admin-github-webhook">
            {app.webhookPingAt ? (
              <Badge variant="tint" tone="success">
                Reached <TimeAgo value={app.webhookPingAt} />
              </Badge>
            ) : (
              <Badge variant="tint" tone="warning">
                Not reached yet
              </Badge>
            )}
          </span>
        </SettingsRow>
      </SettingsSection>
      {app.source === "stored" && (
        <SettingsDangerSection>
          <SettingsRow
            label="Forget this App"
            description="Connected projects stop receiving GitHub events and agent jobs lose their GitHub token. The App stays on GitHub."
          >
            <Button
              type="button"
              variant="outlined"
              intent="danger"
              loading={props.removing}
              onClick={props.onRemove}
              data-testid="admin-github-remove"
            >
              Forget
            </Button>
          </SettingsRow>
        </SettingsDangerSection>
      )}
    </div>
  );
};

export default AdminGitHubApp;
