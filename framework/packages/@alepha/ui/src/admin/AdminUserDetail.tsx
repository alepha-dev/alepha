import * as React from "react";

void React;

import { AlephaError } from "alepha";
import type { AdminAuditController } from "alepha/api/audits";
import type {
  AdminIdentityController,
  AdminSessionController,
  AdminUserController,
  IdentityResource,
  RealmController,
  SessionResource,
} from "alepha/api/users";
import { useAction, useClient, useQuery } from "alepha/react";
import { useAuth } from "alepha/react/auth";
import { FormValidationError, useForm, useFormState } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { useRouter, useRouterState } from "alepha/react/router";
import { HttpError } from "alepha/server";
import {
  History,
  Monitor,
  ShieldCheck,
  Trash2,
  User,
  UserCheck,
  UserX,
} from "lucide-react";
import { useCallback, useState } from "react";

import { PROVIDER_LABELS } from "../auth/providerLabels.ts";
import { Button } from "../core/Button.tsx";
import { useDialog } from "../core/useDialog.tsx";
import { userDisplayName } from "../core/userInitials.ts";
import { useToast } from "../core/useToast.tsx";
import { DetailLayout, type DetailTab } from "../shell/DetailLayout.tsx";
import { useDetailTab } from "../shell/useDetailTab.tsx";
import { AdminUserAvatarControl } from "./AdminUserAvatarControl.tsx";
import { AdminUserDetailAuditsTab } from "./AdminUserDetailAuditsTab.tsx";
import { AdminUserDetailIdentityAside } from "./AdminUserDetailIdentityAside.tsx";
import { AdminUserDetailOverviewTab } from "./AdminUserDetailOverviewTab.tsx";
import { AdminUserDetailPasswordDialog } from "./AdminUserDetailPasswordDialog.tsx";
import { passwordSchema } from "./adminUserDetailPasswordSchema.ts";
import {
  type ProfileIssue,
  profileIssues,
  profilePolicy,
  profileUpdateBody,
} from "./adminUserDetailProfilePolicy.ts";
import {
  type ProfileForm,
  profileSchema,
} from "./adminUserDetailProfileSchema.ts";
import { AdminUserDetailSecurityTab } from "./AdminUserDetailSecurityTab.tsx";
import { AdminUserDetailSessionsTab } from "./AdminUserDetailSessionsTab.tsx";
import { localizeRoles } from "./AdminUsersRolesPicker.tsx";
import { useAdminDetailTrail } from "./useAdminDetailTrail.ts";

export interface AdminUserDetailProps {
  /**
   * Realm name to scope all admin queries. Defaults to the configured
   * user realm.
   */
  userRealmName?: string;
  /**
   * Path to the users list page, for the "Back" link. Defaults to
   * `/admin/users`.
   */
  backPath?: string;
}

type TabKey = "overview" | "security" | "sessions" | "audits";

/**
 * Resolves the id param for this page, preferring `:userId` (the param name
 * `AdminRouter`'s own route declares) and falling back to `:id` (the name
 * this component read exclusively before `AdminRouter` existed).
 *
 * The fallback exists for downstream apps that vendor `@alepha/ui`
 * and declare their own user-detail route as `/users/:id` against
 * this same component. Without it, such an application's next upgrade of
 * `@alepha/ui` would resolve `userId` to `undefined`, fall through to the
 * empty string, and load `AdminUserDetail` with no id at all instead of
 * failing to build.
 */
export const resolveUserDetailId = (params: {
  userId?: string;
  id?: string;
}): string => String(params.userId ?? params.id ?? "");

/**
 * Composition root for the admin user detail page.
 *
 * Owns the data (queries, forms, mutations) and the shell: top bar, tab
 * selection, identity aside. Each tab body lives in its own file beside this
 * one; they render what they are given and hold no fetching of their own.
 */
export const AdminUserDetail = (props: AdminUserDetailProps) => {
  const router = useRouter<any>();
  const routerState = useRouterState();
  const userId = resolveUserDetailId(routerState.params);
  const userClient = useClient<AdminUserController>();
  const sessionClient = useClient<AdminSessionController>();
  const identityClient = useClient<AdminIdentityController>();
  const auditClient = useClient<AdminAuditController>();
  const realmClient = useClient<RealmController>();
  const { tr } = useI18n();
  const toast = useToast();
  const { user: currentUser } = useAuth();
  const dialog = useDialog();

  const [passwordOpen, setPasswordOpen] = useState(false);
  const [tab, setTab] = useDetailTab<TabKey>("overview");

  const isSelf = currentUser?.id === userId;
  const backPath = props.backPath ?? "/admin/users";

  // -- Load user, roles, identities -----------------------------------------
  // All three are read-only fetches via useQuery: each runs on mount, re-runs
  // when realm/id change, aborts on unmount via the passed signal, and exposes
  // refetch(), so the mutations below just call the relevant refetch()
  // instead of bumping a manual reload key.

  // ⚠️ Every query keyed on `userId` is gated on it being non-empty.
  //
  // `resolveUserDetailId` falls back to `""` on purpose, so a vendored
  // consumer declaring `/users/:id` keeps working, but the fallback used to
  // be dispatched anyway. `useRouterState` is a GLOBAL store, so navigating
  // away re-renders this component with the next route's params before it
  // unmounts: `userId` becomes `""`, the dep changes, and the query re-runs
  // with it. The batch then posts `params: { id: "" }` and the server answers
  // `Invalid GUID at /id`: error #358, seven hits, and #118 before it on
  // the previous bundle.
  //
  // Skipping the request is also what makes the fallback fail VISIBLY: with
  // nothing in flight, `loading` is false and `user` is undefined, so the
  // `notFound` branch below renders instead of a 400 nobody sees.
  const hasUserId = userId !== "";

  const userQuery = useQuery(
    {
      enabled: hasUserId,
      handler: ({ signal }) =>
        userClient.getUser(
          {
            params: { id: userId },
            query: { userRealmName: props.userRealmName },
          },
          { request: { signal } },
        ),
      onError: (err) => {
        toast.error(
          tr("admin.userDetail.loadError", { default: "Failed to load user" }),
        );
        console.error(err);
      },
    },
    [userClient, userId, props.userRealmName],
  );
  const user = userQuery.data;

  // Admin > Users > <user> (#Q3571): the list the page belongs to, then the
  // user by name, else username, else email. The route's own "User" crumb
  // stands until the user has loaded.
  const userLabel = user ? userDisplayName(user) : "";
  useAdminDetailTrail(
    "userDetail",
    {
      label: tr("admin.nav.users", { default: "Users" }),
      // Fixed, like the table's links to this page: the UI showcase
      // mounts it outside `AdminRouter`.
      href: "/admin/users",
    },
    userLabel || undefined,
  );

  const rolesQuery = useQuery(
    {
      handler: ({ signal }) =>
        userClient.findRoles(
          { query: { userRealmName: props.userRealmName } },
          { request: { signal } },
        ),
      // Role metadata is non-blocking: swallow errors so the page still loads.
      onError: () => {},
    },
    [userClient, props.userRealmName],
  );
  const availableRoles = localizeRoles(rolesQuery.data ?? [], tr);

  const identitiesQuery = useQuery(
    {
      // Same gate: this one sends `userId` as a filter, so an empty one asks
      // for every identity in the realm rather than failing.
      enabled: hasUserId,
      handler: ({ signal }) =>
        identityClient.findIdentities(
          { query: { userId, size: 100, userRealmName: props.userRealmName } },
          { request: { signal } },
        ),
      // Identities may fail if the controller isn't mounted, non-blocking.
      onError: () => {},
    },
    [identityClient, userId, props.userRealmName],
  );
  const identities = identitiesQuery.data?.content ?? [];

  const realmQuery = useQuery(
    {
      // The realm config query param is `realmName`; the admin endpoints
      // spell the same thing `userRealmName`.
      handler: ({ signal }) =>
        realmClient.getRealmConfig(
          { query: { realmName: props.userRealmName } },
          { request: { signal } },
        ),
      // Realm settings only shape which profile fields are offered: a
      // failure must not block the page. `profilePolicy` degrades to
      // "everything optional" without them.
      onError: () => {},
    },
    [realmClient, props.userRealmName],
  );

  // What the realm collects decides what this form offers and demands.
  // Hardcoding "email is required" here made every save fail (a role change
  // included) on a realm that signs users in by username alone.
  const policy = profilePolicy(realmQuery.data?.settings, user);

  // -- Profile form ---------------------------------------------------------

  const issueMessage = (issue: ProfileIssue): string => {
    if (issue.field === "username") {
      return issue.reason === "required"
        ? tr("admin.userDetail.usernameRequired", {
            default: "Username is required",
          })
        : tr("admin.userDetail.usernameCannotBeCleared", {
            default: "Username cannot be removed once set",
          });
    }
    return issue.reason === "required"
      ? tr("admin.userDetail.emailRequired", {
          default: "Email is required",
        })
      : tr("admin.userDetail.emailCannotBeCleared", {
          default: "Email cannot be removed once set",
        });
  };

  const form = useForm({
    schema: profileSchema,
    initialValues: {
      username: user?.username ?? "",
      email: user?.email ?? "",
      firstName: user?.firstName ?? "",
      lastName: user?.lastName ?? "",
      emailVerified: user?.emailVerified ?? false,
      roles: user?.roles ?? [],
    },
    handler: async (values: ProfileForm) => {
      // Field guards live in the handler, not in the schema, so useForm's
      // initial decode doesn't crash on the empty mount.
      const issue = profileIssues(values, policy, user)[0];
      if (issue) {
        throw new FormValidationError({
          message: issueMessage(issue),
          path: `/${issue.field}`,
        });
      }

      const body = profileUpdateBody(values, policy, user);

      try {
        await userClient.updateUser({
          params: { id: userId },
          query: { userRealmName: props.userRealmName },
          body,
        });
        toast.success(
          tr("admin.userDetail.saved", { default: "Profile saved" }),
        );
        await userQuery.refetch();
      } catch (err) {
        // Throw, never toast. `ActionErrorToaster`, which `AppShell` mounts,
        // already turns an unhandled action error into exactly one toast, and
        // it reads `error.message` - the very string this used to pass to
        // `toast.error` for an `HttpError`. So a refused duplicate email
        // arrived twice, as two identical stacked toasts.
        //
        // What is left here is the other half of the job: making sure the
        // error carries a sentence worth showing. An `HttpError` already does
        // (it is the server's own wording, and "Email already exists" is
        // exactly what the operator needs to read), so it travels as-is.
        // Anything else is transport or a bug, whose message - "Failed to
        // fetch" - says nothing about this form, so it gets replaced.
        //
        // Same division of labour as the auth forms in this package: the
        // handler throws, the toaster shows.
        throw err instanceof HttpError
          ? err
          : new AlephaError(
              tr("admin.userDetail.saveError", {
                default: "Failed to save profile",
              }),
              { cause: err },
            );
      }
    },
  });

  // No `useEffect` re-seeding the form from `userQuery.data` here: the same
  // object is already `useForm`'s `initialValues` above, and `useForm` re-seeds
  // itself when it changes - keeping the fields the user has edited, which the
  // hand-rolled effect could not do. It re-seeded wholesale, so anything typed
  // between pressing Save and the refetch landing was overwritten by data that
  // predates it.

  // -- Set password ---------------------------------------------------------

  const passwordForm = useForm({
    schema: passwordSchema,
    handler: async ({ password, mustChangePassword }) => {
      await userClient.setUserPassword({
        params: { id: userId },
        query: { userRealmName: props.userRealmName },
        body: { password, mustChangePassword },
      });
      toast.success(
        tr("admin.userDetail.passwordSet", {
          default: "Password updated",
        }),
      );
      passwordForm.input.password.set?.("");
      passwordForm.input.mustChangePassword.set?.(false);
      setPasswordOpen(false);
      // A user created without a password gets its `credentials` identity
      // now: the Security tab reads it from here.
      await identitiesQuery.refetch();
    },
  });
  const { loading: passwordSubmitting } = useFormState(passwordForm, [
    "loading",
  ]);

  // -- Enable/disable -------------------------------------------------------

  const toggleEnabled = useAction(
    {
      handler: async () => {
        if (!user || isSelf) return;
        const enable = !user.enabled;
        const label =
          user.email ||
          user.username ||
          tr("admin.userDetail.thisUser", {
            default: "this user",
          });
        const ok = await dialog.confirm({
          title: enable
            ? tr("admin.userDetail.enableTitle", { default: "Enable user" })
            : tr("admin.userDetail.disableTitle", { default: "Disable user" }),
          description: enable
            ? tr("admin.userDetail.enableConfirm", {
                default: `Enable ${label}?`,
                args: [String(label)],
              })
            : tr("admin.userDetail.disableConfirm", {
                default: `Disable ${label}? They will no longer be able to sign in.`,
                args: [String(label)],
              }),
          destructive: !enable,
        });
        if (!ok) return;
        await userClient.updateUser({
          params: { id: userId },
          query: { userRealmName: props.userRealmName },
          body: { enabled: enable },
        });
        await userQuery.refetch();
        toast.success(
          enable
            ? tr("admin.userDetail.enabled", { default: "User enabled" })
            : tr("admin.userDetail.disabled", { default: "User disabled" }),
        );
      },
    },
    [user, isSelf],
  );

  // -- Delete ---------------------------------------------------------------

  const deleteUser = useAction(
    {
      handler: async () => {
        if (!user || isSelf) return;
        const label =
          user.email ||
          user.username ||
          tr("admin.userDetail.thisUser", {
            default: "this user",
          });
        const ok = await dialog.confirm({
          title: tr("admin.userDetail.deleteTitle", { default: "Delete user" }),
          description: tr("admin.userDetail.deleteConfirm", {
            default: `Permanently delete ${label}? This action cannot be undone.`,
            args: [String(label)],
          }),
          destructive: true,
          confirmLabel: tr("admin.userDetail.deleteCta", { default: "Delete" }),
        });
        if (!ok) return;
        await userClient.deleteUser({
          params: { id: userId },
          query: { userRealmName: props.userRealmName },
        });
        toast.success(
          tr("admin.userDetail.deleted", { default: "User deleted" }),
        );
        await router.push(backPath);
      },
    },
    [user, isSelf],
  );

  // -- Remove social auth ---------------------------------------------------

  const removeIdentity = useAction<[IdentityResource]>(
    {
      handler: async (_ctx, identity) => {
        const provider =
          PROVIDER_LABELS[identity.provider] ?? identity.provider;
        const ok = await dialog.confirm({
          title: tr("admin.userDetail.removeIdentityTitle", {
            default: "Remove connection",
          }),
          description: tr("admin.userDetail.removeIdentityConfirm", {
            default: `Remove the ${provider} connection? The user will no longer be able to sign in with it.`,
            args: [provider],
          }),
          destructive: true,
        });
        if (!ok) return;
        await identityClient.deleteIdentity({
          params: { id: identity.id },
          query: { userRealmName: props.userRealmName },
        });
        toast.success(
          tr("admin.userDetail.identityRemoved", {
            default: "Connection removed",
          }),
        );
        await identitiesQuery.refetch();
      },
    },
    [props.userRealmName],
  );

  // -- Clear the second factor ----------------------------------------------

  /*
   * Same endpoint as `removeIdentity`: a TOTP enrollment is an identity row,
   * and `admin:identity:delete` already means "can take away a way into this
   * account". What differs is what the operator is told: this does not remove
   * a sign-in method, it removes the check that sits after one, so the wording
   * of `removeIdentity` would be actively wrong here.
   *
   * It is also the single action an attacker holding an admin session wants
   * most, which is why it confirms rather than firing on one click.
   */
  const clearTotp = useAction<[IdentityResource]>(
    {
      handler: async (_ctx, identity) => {
        // Named, the same way `toggleEnabled` and `remove` name theirs. An
        // admin can have several user pages open, and this is the one action
        // whose confirmation must leave no doubt about whose account it is.
        const label =
          user?.email ||
          user?.username ||
          tr("admin.userDetail.thisUser", { default: "this user" });
        const ok = await dialog.confirm({
          title: tr("admin.userDetail.clearTotpTitle", {
            default: "Clear second factor",
          }),
          description: tr("admin.userDetail.clearTotpConfirm", {
            default: `${label} will sign in with their password alone until they enroll an authenticator app again. Do this only when they have lost both the device and their recovery codes.`,
            args: [String(label)],
          }),
          destructive: true,
        });
        if (!ok) return;
        await identityClient.deleteIdentity({
          params: { id: identity.id },
          query: { userRealmName: props.userRealmName },
        });
        toast.success(
          tr("admin.userDetail.totpCleared", {
            default: "Second factor cleared",
          }),
        );
        await identitiesQuery.refetch();
      },
    },
    [props.userRealmName],
  );

  // -- Passkeys --------------------------------------------------------------

  /*
   * One passkey is the identity delete; all of them is one call, for a lost
   * phone. Neither signs the user out, and the confirmation says so: the
   * sessions tab is the tool for that.
   */
  const revokePasskey = useAction<[IdentityResource]>(
    {
      handler: async (_ctx, identity) => {
        const ok = await dialog.confirm({
          title: tr("admin.userDetail.revokePasskeyTitle", {
            default: "Revoke this passkey?",
          }),
          description: tr("admin.userDetail.revokePasskeyConfirm", {
            default:
              "The user can no longer sign in with it. Their current sessions stay signed in: revoke them from the Sessions tab if the device is lost.",
          }),
          destructive: true,
        });
        if (!ok) return;
        await identityClient.deleteIdentity({
          params: { id: identity.id },
          query: { userRealmName: props.userRealmName },
        });
        toast.success(
          tr("admin.userDetail.passkeyRevoked", { default: "Passkey revoked" }),
        );
        await identitiesQuery.refetch();
      },
    },
    [props.userRealmName],
  );

  const revokeAllPasskeys = useAction<[]>(
    {
      handler: async () => {
        const ok = await dialog.confirm({
          title: tr("admin.userDetail.revokeAllPasskeysTitle", {
            default: "Revoke every passkey?",
          }),
          description: tr("admin.userDetail.revokeAllPasskeysConfirm", {
            default:
              "The user can no longer sign in with any of them. Their current sessions stay signed in: revoke them from the Sessions tab if a device is lost.",
          }),
          destructive: true,
        });
        if (!ok) return;
        await identityClient.revokeUserPasskeys({
          params: { userId },
          query: { userRealmName: props.userRealmName },
        });
        toast.success(
          tr("admin.userDetail.passkeysRevoked", {
            default: "Passkeys revoked",
          }),
        );
        await identitiesQuery.refetch();
      },
    },
    [props.userRealmName, userId],
  );

  // -- Sessions / audits fetchers -------------------------------------------

  const sessionsFetcher = useCallback(
    (params: { page: number; size: number; sort?: string }) =>
      sessionClient.findSessions({
        query: { ...params, userId, userRealmName: props.userRealmName },
      }),
    [sessionClient, userId, props.userRealmName],
  );

  const auditsFetcher = useCallback(
    (params: { page: number; size: number; sort?: string }) =>
      auditClient.findByUser({ params: { userId }, query: params }),
    [auditClient, userId],
  );

  const revokeSession = useAction<[SessionResource, () => void]>(
    {
      handler: async (_ctx, s, refresh) => {
        const ok = await dialog.confirm({
          title: tr("admin.userDetail.revokeTitle", {
            default: "Revoke session",
          }),
          description: tr("admin.userDetail.revokeConfirm", {
            default:
              "Revoke this session? The user will be signed out on the matching device.",
          }),
          destructive: true,
        });
        if (!ok) return;
        await sessionClient.deleteSession({
          params: { id: s.id },
          query: { userRealmName: props.userRealmName },
        });
        refresh();
      },
    },
    [props.userRealmName],
  );

  const bulkRevokeSessions = useAction<
    [SessionResource[], { refresh: () => void; clearSelection: () => void }]
  >(
    {
      handler: async (_ctx, items, ctx) => {
        const ok = await dialog.confirm({
          title: tr("admin.userDetail.bulkRevokeTitle", {
            default: "Revoke sessions",
          }),
          description: tr("admin.userDetail.bulkRevokeConfirm", {
            default: `Revoke ${items.length} sessions?`,
            args: [String(items.length)],
          }),
          destructive: true,
        });
        if (!ok) return;
        await sessionClient.deleteSessions({
          query: { userRealmName: props.userRealmName },
          body: { ids: items.map((s) => s.id) },
        });
        ctx.clearSelection();
        ctx.refresh();
      },
    },
    [props.userRealmName],
  );

  // -- Render ---------------------------------------------------------------

  // A `credentials` identity means a password is set. Password sign-in lives
  // in its own card; the social providers are everything else.
  const hasPassword = identities.some((id) => id.provider === "credentials");
  const socialIdentities = identities.filter(
    (id) => id.provider !== "credentials",
  );

  const tabs: DetailTab[] = [
    {
      value: "overview",
      icon: User,
      label: tr("admin.userDetail.tabOverview", { default: "Overview" }),
    },
    {
      value: "security",
      icon: ShieldCheck,
      label: tr("admin.userDetail.tabSecurity", { default: "Security" }),
    },
    {
      value: "sessions",
      icon: Monitor,
      label: tr("admin.userDetail.tabSessions", { default: "Sessions" }),
    },
    {
      value: "audits",
      icon: History,
      label: tr("admin.userDetail.tabAudits", { default: "Audit log" }),
    },
  ];

  return (
    <>
      <DetailLayout
        loading={userQuery.loading && !user}
        notFound={
          user
            ? undefined
            : {
                message: tr("admin.userDetail.notFound", {
                  default: "User not found.",
                }),
                backLabel: tr("admin.userDetail.back", {
                  default: "Back to users",
                }),
                onBack: () => void router.push(backPath),
              }
        }
        aside={
          user ? (
            // The avatar is its own edit control (#Q3663), wrapped around
            // the picture the aside draws. It is the plain picture when the
            // realm has avatars off: the endpoint is unregistered there, so
            // `can()` is false.
            <AdminUserDetailIdentityAside
              user={user}
              renderAvatar={(avatar) => (
                <AdminUserAvatarControl
                  user={user}
                  onChanged={() => void userQuery.refetch()}
                >
                  {avatar}
                </AdminUserAvatarControl>
              )}
            />
          ) : null
        }
        tabs={tabs}
        tab={tab}
        onTabChange={(v) => setTab(v as TabKey)}
        actions={
          <>
            <Button
              variant="outlined"
              size="lg"
              loading={toggleEnabled.loading}
              disabled={isSelf}
              onClick={() => toggleEnabled.run()}
            >
              {user?.enabled ? (
                <>
                  <UserX className="size-4" />
                  {tr("admin.userDetail.disable", { default: "Disable" })}
                </>
              ) : (
                <>
                  <UserCheck className="size-4" />
                  {tr("admin.userDetail.enable", { default: "Enable" })}
                </>
              )}
            </Button>
            <Button
              variant="outlined"
              intent="danger"
              size="lg"
              loading={deleteUser.loading}
              disabled={isSelf}
              onClick={() => deleteUser.run()}
            >
              <Trash2 className="size-4" />
              {tr("admin.userDetail.delete", { default: "Delete user" })}
            </Button>
          </>
        }
      >
        {tab === "overview" && (
          <AdminUserDetailOverviewTab
            form={form}
            availableRoles={availableRoles}
            policy={policy}
          />
        )}

        {tab === "security" && (
          <AdminUserDetailSecurityTab
            hasPassword={hasPassword}
            socialIdentities={socialIdentities}
            removeIdentity={removeIdentity}
            clearTotp={clearTotp}
            revokePasskey={revokePasskey}
            revokeAllPasskeys={revokeAllPasskeys}
            onChangePassword={() => setPasswordOpen(true)}
          />
        )}

        {tab === "sessions" && (
          <AdminUserDetailSessionsTab
            userId={userId}
            fetch={sessionsFetcher}
            revokeSession={revokeSession}
            bulkRevokeSessions={bulkRevokeSessions}
          />
        )}

        {tab === "audits" && (
          <AdminUserDetailAuditsTab userId={userId} fetch={auditsFetcher} />
        )}
      </DetailLayout>

      <AdminUserDetailPasswordDialog
        open={passwordOpen}
        onOpenChange={setPasswordOpen}
        form={passwordForm}
        submitting={passwordSubmitting}
      />
    </>
  );
};

export default AdminUserDetail;
