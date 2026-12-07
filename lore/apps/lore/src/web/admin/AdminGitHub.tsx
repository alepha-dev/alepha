import { Button } from "@alepha/ui";
import { AdminPage, useConfirmedAction } from "@alepha/ui/admin";
import { Control } from "@alepha/ui/form";
import { SettingsRow, SettingsSection } from "@alepha/ui/settings";
import type { AdminGitHubController } from "@lore/core/api";
import { useAction, useClient, useQuery } from "alepha/react";
import { useForm, useFormValues } from "alepha/react/form";
import { useRouterState } from "alepha/react/router";
import { useEffect, useRef } from "react";

import AdminGitHubApp from "./AdminGitHubApp.tsx";
import AdminGitHubDeliveries from "./AdminGitHubDeliveries.tsx";
import { adminGitHubManifestFormSchema } from "./adminGitHubManifestFormSchema.ts";

/**
 * Admin > GitHub (#Q4360, epic #E177): the instance's one GitHub App.
 *
 * With no App, a form creates one through GitHub's manifest flow: the
 * server answers the manifest and a signed state, and the browser posts
 * them to GitHub in a form of its own, since GitHub reads the manifest from
 * a form post and nothing else. GitHub sends the admin back here with
 * `?code&state`, which this page hands to the server once, then drops from
 * the address.
 *
 * With one, the page shows where it comes from, its slug and install link,
 * the webhook URL and whether GitHub's ping reached it. No secret is ever
 * shown. Literal English, like the rest of the Lore admin.
 */
const AdminGitHub = () => {
  const client = useClient<AdminGitHubController>();
  const router = useRouterState();
  const code = router.url.searchParams.get("code") ?? undefined;
  const state = router.url.searchParams.get("state") ?? undefined;

  const status = useQuery(
    {
      key: ["admin-github-app"],
      handler: () => client.getGitHubApp(),
    },
    [client],
  );

  const form = useForm({
    schema: adminGitHubManifestFormSchema,
    initialValues: { name: "", organization: "", public: true },
    handler: () => undefined,
  });
  const values = useFormValues(form);

  const create = useAction<[], void>(
    {
      handler: async () => {
        const start = await client.startGitHubAppManifest({
          body: {
            ...(values.name?.trim() ? { name: values.name.trim() } : {}),
            ...(values.organization?.trim()
              ? { organization: values.organization.trim() }
              : {}),
            public: values.public !== false,
          },
        });
        const post = document.createElement("form");
        post.method = "POST";
        post.action = start.action;
        const field = document.createElement("input");
        field.type = "hidden";
        field.name = "manifest";
        field.value = start.manifest;
        post.appendChild(field);
        document.body.appendChild(post);
        post.submit();
      },
    },
    [client, values.name, values.organization, values.public],
  );

  const complete = useAction<[code: string, state: string], void>(
    {
      handler: async (_context, returned, returnedState) => {
        await client.completeGitHubAppManifest({
          body: { code: returned, state: returnedState },
        });
        await status.refetch();
      },
    },
    [client, status],
  );

  // GitHub's one-time code, handed over once, then dropped from the address
  // so a reload does not send a used code again.
  const handed = useRef(false);
  useEffect(() => {
    if (!code || !state || handed.current) return;
    handed.current = true;
    window.history.replaceState(null, "", window.location.pathname);
    void complete.run(code, state);
  }, [code, state, complete]);

  const remove = useConfirmedAction(
    {
      confirm: () => ({
        title: "Forget this GitHub App?",
        description:
          "Connected projects stop receiving GitHub events and agent jobs lose their GitHub token. The App stays on GitHub.",
        confirmLabel: "Forget",
        destructive: true,
      }),
      handler: async () => {
        await client.removeGitHubApp();
        await status.refetch();
      },
      success: () => "GitHub App forgotten",
    },
    [client, status],
  );

  const app = status.data;
  const busy = create.loading || complete.loading;

  return (
    // Two columns on a desktop (#Q4661): the App's settings on the left,
    // its deliveries filling the rest and scrolling inside their table.
    // Stacked below `lg`, where the page scrolls as a whole.
    <AdminPage className="overflow-y-auto p-4 lg:flex-row lg:gap-6 lg:overflow-hidden">
      <div
        // Beside the deliveries a fixed column; alone, the setup form takes
        // a reading width rather than a strip.
        className={
          app?.configured
            ? "flex flex-col gap-6 lg:w-[30rem] lg:shrink-0 lg:overflow-y-auto"
            : "flex w-full max-w-3xl flex-col gap-6"
        }
        data-testid="admin-github"
      >
        {app?.configured ? (
          <AdminGitHubApp
            app={app}
            onRemove={() => remove.run()}
            removing={remove.loading}
          />
        ) : (
          <SettingsSection
            title="GitHub App"
            description="Create this Lore's GitHub App: GitHub asks you to confirm it, then sends you back here."
          >
            {app?.missing && app.missing.length > 0 && (
              <SettingsRow
                label="Missing environment variables"
                description={
                  <span data-testid="admin-github-missing">
                    {app.missing.join(", ")}
                  </span>
                }
              />
            )}
            {!app?.webhookUrl && app && (
              <SettingsRow
                label="Webhook URL"
                description={
                  <span data-testid="admin-github-no-url">
                    PUBLIC_URL is not set
                  </span>
                }
              />
            )}
            <SettingsRow label="App name">
              <Control
                input={form.input.name}
                disabled={busy}
                label=""
                inputProps={{
                  "aria-label": "App name",
                  "data-testid": "admin-github-name",
                }}
              />
            </SettingsRow>
            <SettingsRow
              label="Organization"
              description="Who owns the App on GitHub: who can open its settings, rotate its keys or delete it. Empty for your own account. It does not limit which repositories projects connect."
            >
              <Control
                input={form.input.organization}
                disabled={busy}
                label=""
                inputProps={{
                  "aria-label": "Organization",
                  "data-testid": "admin-github-organization",
                }}
              />
            </SettingsRow>
            <SettingsRow
              label="Anyone can install it"
              description="Off, GitHub lets only the owner above install the App, so projects connect only the owner's repositories. On, the App has a public page on GitHub showing its name and this Lore's address."
            >
              <Control
                input={form.input.public}
                switch
                disabled={busy}
                label=""
                inputProps={{
                  "aria-label": "Anyone can install it",
                  "data-testid": "admin-github-public",
                }}
              />
            </SettingsRow>
            <SettingsRow label="Create the App on GitHub">
              <Button
                type="button"
                loading={busy}
                disabled={!app?.webhookUrl}
                onClick={() => create.run()}
                data-testid="admin-github-create"
              >
                Create the GitHub App
              </Button>
            </SettingsRow>
          </SettingsSection>
        )}
      </div>
      {app?.configured && <AdminGitHubDeliveries />}
    </AdminPage>
  );
};

export default AdminGitHub;
