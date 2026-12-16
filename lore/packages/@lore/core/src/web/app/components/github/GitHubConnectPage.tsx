import { Button, Card, CardContent, CardHeader, CardTitle } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import { GitPullRequest } from "lucide-react";
import { useEffect } from "react";

import type { GitHubConnectCallbackResult } from "../../../../api/schemas/githubConnectCallbackResultSchema.ts";
import type { I18n } from "../../services/I18n.ts";

export interface GitHubConnectPageProps {
  result?: GitHubConnectCallbackResult;
  error?: string;
}

/**
 * `/github/connect` (#Q4362): where GitHub sends a member back after
 * installing the instance's App, or after authorizing it where it is
 * installed already (#Q4651), the App's callback URL.
 *
 * The page's loader (`CoreRouter.githubConnect`) hands GitHub's query to the
 * server once; this page shows what came of it. Since #Q5298 the only
 * return is an account install: the GitHub code accounts it made, after
 * which the page goes to the project's Accounts settings, where a repository
 * is connected through one of them. A request an organization owner must
 * approve says so. The used code is dropped from the address.
 */
const GitHubConnectPage = (props: GitHubConnectPageProps) => {
  const { tr } = useI18n<I18n, "en">();
  const router = useRouter<any>();
  const result = props.result;

  const toSettings = (slug: string) =>
    router.push("projectSettingsBanner", { params: { projectSlug: slug } });

  useEffect(() => {
    window.history.replaceState(null, "", window.location.pathname);
    if (result?.outcome === "account") {
      void router.push("projectSettingsAccounts", {
        params: { projectSlug: result.projectSlug },
      });
    }
    // Once, at mount: the loader's answer does not change.
  }, []);

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-4 p-6">
      <Card data-testid="github-connect">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <GitPullRequest className="size-4" />
            {tr("github.connect.title")}
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 text-sm">
          {props.error ? (
            <p className="text-danger-text" data-testid="github-connect-error">
              {props.error}
            </p>
          ) : result?.outcome === "requested" ? (
            <p data-testid="github-connect-requested">
              {tr("github.connect.requested")}
            </p>
          ) : (
            <p className="text-muted-foreground">
              {tr("github.connect.working")}
            </p>
          )}
          {result && (
            <div>
              <Button
                type="button"
                variant="minimal"
                onClick={() => toSettings(result.projectSlug)}
              >
                {tr("github.connect.back")}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
};

export default GitHubConnectPage;
