import type {
  MyIdentity,
  MyPasskeyList,
  MyIdentityController,
  MyMfaController,
  MyMfaStatus,
  MyPasswordController,
  PasskeyProof,
  PasskeyProofKind,
  RealmConfig,
} from "alepha/api/users";
import {
  type RunResult,
  useAction,
  useClient,
  useInject,
  useQuery,
} from "alepha/react";
import { ReactAuthTransport, useAuth } from "alepha/react/auth";
import { useI18n } from "alepha/react/i18n";
import {
  KeyRound,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { PROVIDER_LABELS } from "../auth/providerLabels.ts";
import { ACCOUNT_PASSKEYS_KEY, usePasskey } from "../auth/usePasskey.ts";
import { BrandIcon } from "../core/BrandIcon.tsx";
import { Button } from "../core/Button.tsx";
import { useDialog } from "../core/useDialog.tsx";
import { useToast } from "../core/useToast.tsx";
import { SettingsDangerSection } from "../settings/SettingsDangerSection.tsx";
import { SettingsRow } from "../settings/SettingsRow.tsx";
import { SettingsSection } from "../settings/SettingsSection.tsx";
import { AccountDeleteDialog } from "./AccountDeleteDialog.tsx";
import { AccountMfaDialog } from "./AccountMfaDialog.tsx";
import { AccountPage } from "./AccountPage.tsx";
import { AccountPasskeyProofDialog } from "./AccountPasskeyProofDialog.tsx";
import { AccountPasskeys } from "./AccountPasskeys.tsx";
import { AccountPasswordDialog } from "./AccountPasswordDialog.tsx";
import { AccountRecoveryCodesDialog } from "./AccountRecoveryCodesDialog.tsx";
import type { AccountSecurityProps } from "./AccountSecurity.tsx";

export interface AccountSecurityViewProps extends AccountSecurityProps {
  identities: MyIdentity[];

  /**
   * Carries `settings.mfa`, which decides whether the two-factor row is
   * offered at all. Absent, the row renders: the safer guess, since hiding a
   * factor a realm does want is a worse failure than showing one it does not,
   * because the server refuses the enrollment either way.
   */
  realmConfig?: RealmConfig;
}

/**
 * How you get in, and how to stop existing.
 *
 * The delete-account row lives here rather than on Profile because the
 * re-authentication it demands is the same material as everything else on
 * this page, and because a destructive action on the page you land on by
 * default is a worse default than one behind a deliberate click.
 */
export const AccountSecurityView = (props: AccountSecurityViewProps) => {
  const api = useClient<MyIdentityController>();
  const mfaApi = useClient<MyMfaController>();
  const passwordApi = useClient<MyPasswordController>();
  const passkey = usePasskey();
  const auth = useAuth();
  const transport = useInject(ReactAuthTransport);
  const dialog = useDialog();
  const toaster = useToast();
  const { l, tr } = useI18n();

  const [identities, setIdentities] = useState<MyIdentity[]>(props.identities);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [mfaOpen, setMfaOpen] = useState(false);
  const [passkeys, setPasskeys] = useState<MyPasskeyList>();
  const [removingPassword, setRemovingPassword] = useState(false);
  const [linking, setLinking] = useState<string>();

  const { data: mfa, refetch: reloadMfa } = useQuery<MyMfaStatus>(
    { handler: () => mfaApi.getMyMfa() as Promise<MyMfaStatus> },
    [],
  );

  const hasPassword = identities.some((it) => it.provider === "credentials");

  /**
   * The proof a change to how the account signs in asks for. The server
   * says it with the passkey list; until that answers, a password is owed
   * by an account that has one.
   */
  const proofKind: PasskeyProofKind =
    passkeys?.proof ?? (hasPassword ? "password" : "none");

  /**
   * A TOTP enrollment is stored as an identity row, but it is not a way to
   * sign in. Listing it here would both duplicate the two-factor row below
   * and offer a Remove button that strips the factor without asking for a
   * code, which is exactly what `disableTotp` refuses to do.
   */
  const signInMethods = identities.filter((it) => it.provider !== "totp");

  /**
   * The server lists passkeys apart from the identities, and counts the
   * usable ones as ways to sign in: so does the Remove affordance below.
   */
  const usablePasskeys = passkeys?.items.filter((it) => it.usable).length ?? 0;
  const waysIn = signInMethods.length + usablePasskeys;

  /**
   * A realm can turn the authenticator-app factor off. Offering a Set up
   * button then walks the user through a QR, ten recovery codes and an "On"
   * badge for a factor the login gate will never ask for, so the row is not
   * offered at all.
   *
   * An enrollment that predates the setting is the exception: it stays
   * visible, because hiding it would strand a factor the user can neither see
   * nor remove.
   */
  const totpDisabled = props.realmConfig?.settings?.mfa?.totp === "disabled";
  const totpStranded = totpDisabled && !!mfa?.totp.enabled;
  const showMfaRow = !totpDisabled || totpStranded;

  /**
   * A realm whose `signIn` lists no password takes none: there is no
   * password to set or change, and the server refuses both. A password from
   * before stays in the list of sign-in methods above, with its Remove.
   * A missing list means `["password"]`, as on the server.
   */
  const passwordOffered = (
    props.realmConfig?.settings?.signIn ?? ["password"]
  ).includes("password");

  /**
   * The realm's providers this account does not have yet. The way back from
   * the provider goes by a cookie, so a client that holds its session
   * otherwise (a native app) offers none.
   */
  const linkable = transport.cookies
    ? (props.realmConfig?.authenticationMethods ?? []).filter(
        (method) =>
          method.type !== "CREDENTIALS" &&
          !identities.some((it) => it.provider === method.name),
      )
    : [];

  // The provider's callback says in the address that nothing was added. Said
  // once, then taken out of it, or a reload would say it again.
  useEffect(() => {
    const url = new URL(window.location.href);
    const reason = url.searchParams.get("link_error");
    if (!reason) {
      return;
    }
    url.searchParams.delete("link_error");
    window.history.replaceState(window.history.state, "", url);
    toaster.error(
      reason === "taken"
        ? tr("account.security.linkTaken", {
            default: "It already signs in another account.",
          })
        : reason === "held"
          ? tr("account.security.linkHeld", {
              default: "This account already has one.",
            })
          : tr("account.security.linkFailed", {
              default: "The sign-in method could not be added. Try again.",
            }),
    );
  }, []);

  const reload = async () => setIdentities(await api.listMyIdentities());

  /**
   * Turning it off asks for a current code rather than just a confirmation.
   * A session alone is not proof: someone at an unattended signed-in browser
   * could otherwise strip the factor and come back later at leisure.
   */
  const disableMfa = useAction<[]>(
    {
      handler: async () => {
        const code = await dialog.prompt({
          title: tr("account.security.mfaDisableTitle", {
            default: "Turn off two-factor authentication?",
          }),
          description: tr("account.security.mfaDisableDescription", {
            default:
              "Enter a code from your authenticator app, or one of your recovery codes.",
          }),
          confirmLabel: tr("account.security.mfaTurnOff", {
            default: "Turn off",
          }),
        });
        if (!code) {
          return;
        }
        await mfaApi.disableTotp({ body: { code: String(code) } });
        await reloadMfa();
        toaster.success(
          tr("account.security.mfaDisabled", {
            default: "Two-factor authentication is off",
          }),
        );
      },
    },
    [dialog, mfaApi, reloadMfa, toaster, tr],
  );

  const [newCodes, setNewCodes] = useState<string[]>();

  /**
   * A new set of recovery codes, for somebody who used some up or lost them
   * (#Q2518). Asks for a code first, like turning the factor off: new codes
   * are a way in, so a live session alone must not be able to mint them. A
   * refusal (a wrong code) is toasted by the app's `ActionErrorToaster`.
   */
  const regenerateCodes = useAction<[], void>(
    {
      handler: async () => {
        const code = await dialog.prompt({
          title: tr("account.security.mfaRegenerateTitle", {
            default: "Get new recovery codes?",
          }),
          description: tr("account.security.mfaRegenerateDescription", {
            default:
              "Your current recovery codes stop working. Enter a code from your authenticator app, or one of your recovery codes.",
          }),
          confirmLabel: tr("account.security.mfaRegenerate", {
            default: "New recovery codes",
          }),
        });
        if (!code) {
          return;
        }
        const result = await mfaApi.regenerateRecoveryCodes({
          body: { code: String(code) },
        });
        setNewCodes(result.recoveryCodes);
        await reloadMfa();
      },
    },
    [mfaApi, dialog],
  );

  // The last-identity refusal arrives as an error whose message is the whole
  // point; the app's ActionErrorToaster shows it verbatim.
  const unlink = useAction<[identity: MyIdentity]>(
    {
      handler: async (_ctx, identity) => {
        const label = PROVIDER_LABELS[identity.provider] ?? identity.provider;
        const ok = await dialog.confirm({
          title: tr("account.security.unlinkTitle", {
            default: "Remove $1?",
            args: [label],
          }),
          description: tr("account.security.unlinkDescription", {
            default: "You will no longer be able to sign in with $1.",
            args: [label],
          }),
          confirmLabel: tr("account.security.unlink", { default: "Remove" }),
          destructive: true,
        });
        if (!ok) {
          return;
        }
        // The password goes through its own route, which asks for it.
        if (identity.provider === "credentials") {
          setRemovingPassword(true);
          return;
        }
        await api.unlinkMyIdentity({ params: { id: identity.id } });
        await reload();
      },
    },
    [api, dialog, tr],
  );

  /**
   * Leave for the provider, and come back on this very page of the account.
   */
  const link = useAction<[provider: string, proof?: PasskeyProof]>(
    {
      handler: async (_ctx, provider, proof) => {
        const back = new URL(window.location.href);
        back.searchParams.set("account", "security");
        const { url } = await api.linkMyIdentity({
          body: { provider, proof, redirect: back.pathname + back.search },
        });
        window.location.assign(url);
      },
      // With a proof, the dialog that asked for it shows the refusal.
      onError: useCallback(
        (error: Error) => {
          if (proofKind === "none") {
            toaster.error(error.message);
          }
        },
        [proofKind, toaster],
      ),
    },
    [api],
  );

  // A wrong password is shown on the proof dialog's own field, not toasted.
  // The passkey list is read again: it carries the proof the next change
  // asks for, which is no longer the password.
  const removePassword = useAction<[currentPassword: string]>(
    {
      handler: async (_ctx, currentPassword) => {
        await passwordApi.removeMyPassword({ body: { currentPassword } });
        await reload();
      },
      invalidates: [ACCOUNT_PASSKEYS_KEY],
      onError: useCallback(() => {}, []),
    },
    [passwordApi],
  );

  const removePasswordWith = (
    proof: PasskeyProof,
  ): Promise<RunResult<unknown>> =>
    removePassword.run(proof.currentPassword ?? "");

  return (
    <AccountPage variant="form">
      <SettingsSection
        title={tr("account.security.methodsTitle", {
          default: "Sign-in methods",
        })}
        description={tr("account.security.methodsDescription", {
          default:
            "At least one must remain. Removing the last would lock you out permanently.",
        })}
      >
        {signInMethods.map((identity) => (
          <SettingsRow
            key={identity.id}
            label={PROVIDER_LABELS[identity.provider] ?? identity.provider}
            description={tr("account.security.addedAt", {
              default: "Added $1",
              args: [l(identity.createdAt, { date: "ll" })],
            })}
          >
            {waysIn > 1 ? (
              <Button
                variant="minimal"
                size="sm"
                onClick={() => unlink.run(identity)}
                aria-label={tr("account.security.unlinkAria", {
                  default: "Remove $1",
                  args: [identity.provider],
                })}
              >
                <Trash2 className="size-4" />
              </Button>
            ) : null}
          </SettingsRow>
        ))}

        {linkable.map((method) => {
          const label = PROVIDER_LABELS[method.name] ?? method.name;
          return (
            <SettingsRow key={method.name} label={label}>
              <Button
                variant="solid"
                intent="none"
                size="sm"
                loading={link.loading}
                onClick={() =>
                  proofKind === "none"
                    ? void link.run(method.name)
                    : setLinking(method.name)
                }
                aria-label={tr("account.security.linkAria", {
                  default: "Connect $1",
                  args: [label],
                })}
              >
                <BrandIcon provider={method.name} />
                {tr("account.security.link", { default: "Connect" })}
              </Button>
            </SettingsRow>
          );
        })}

        {showMfaRow ? (
          <SettingsRow
            label={tr("account.security.mfa", {
              default: "Two-factor authentication",
            })}
            description={
              totpStranded
                ? tr("account.security.mfaNoLongerUsed", {
                    default:
                      "This site no longer asks for a code. You can remove it.",
                  })
                : mfa?.totp.enabled
                  ? // Two calls, not one with a computed key: the FR coverage spec
                    // finds keys by matching a literal right after `tr(`, so a key
                    // chosen at runtime is invisible to it and would rot silently.
                    mfa.totp.recoveryCodesLeft === 1
                    ? tr("account.security.mfaOnOneCode", {
                        default: "On. $1 recovery code left.",
                        args: [String(mfa.totp.recoveryCodesLeft)],
                      })
                    : tr("account.security.mfaOnCodes", {
                        default: "On. $1 recovery codes left.",
                        args: [String(mfa.totp.recoveryCodesLeft)],
                      })
                  : tr("account.security.mfaOff", {
                      default:
                        "Ask for a code from an authenticator app as well as your password.",
                    })
            }
          >
            {mfa?.totp.enabled ? (
              <div className="flex gap-2">
                {!totpStranded ? (
                  <Button
                    variant="minimal"
                    size="sm"
                    loading={regenerateCodes.loading}
                    onClick={() => void regenerateCodes.run()}
                  >
                    <RefreshCw className="size-4" />
                    {tr("account.security.mfaRegenerate", {
                      default: "New recovery codes",
                    })}
                  </Button>
                ) : null}
                <Button
                  variant="solid"
                  intent="none"
                  size="sm"
                  onClick={() => disableMfa.run()}
                >
                  <ShieldOff className="size-4" />
                  {tr("account.security.mfaTurnOff", { default: "Turn off" })}
                </Button>
              </div>
            ) : (
              <Button
                variant="solid"
                intent="none"
                size="sm"
                onClick={() => setMfaOpen(true)}
              >
                <ShieldCheck className="size-4" />
                {tr("account.security.mfaSetUp", { default: "Set up" })}
              </Button>
            )}
          </SettingsRow>
        ) : null}

        {passwordOffered ? (
          <SettingsRow
            label={tr("account.security.password", { default: "Password" })}
            description={
              hasPassword
                ? tr("account.security.passwordChangeHint", {
                    default: "Changing it signs out every other device.",
                  })
                : tr("account.security.passwordSetHint", {
                    default:
                      "This account signs in without a password. Add one as a fallback.",
                  })
            }
          >
            <Button
              variant="solid"
              intent="none"
              size="sm"
              onClick={() => setPasswordOpen(true)}
            >
              <KeyRound className="size-4" />
              {hasPassword
                ? tr("account.security.passwordChange", {
                    default: "Change password",
                  })
                : tr("account.security.passwordSet", {
                    default: "Set a password",
                  })}
            </Button>
          </SettingsRow>
        ) : null}
      </SettingsSection>

      <AccountPasskeys realmConfig={props.realmConfig} onLoaded={setPasskeys} />

      <SettingsDangerSection
        description={tr("account.security.dangerDescription", {
          default: "This cannot be undone.",
        })}
      >
        <SettingsRow
          label={tr("account.security.delete", {
            default: "Delete this account",
          })}
          description={tr("account.security.deleteDescription", {
            default:
              "Removes your account, its sign-in methods and every session.",
          })}
        >
          <Button
            variant="outlined"
            intent="danger"
            size="sm"
            onClick={() => setDeleteOpen(true)}
          >
            {tr("account.security.deleteButton", {
              default: "Delete account",
            })}
          </Button>
        </SettingsRow>
      </SettingsDangerSection>

      <AccountPasswordDialog
        open={passwordOpen}
        hasPassword={hasPassword}
        proof={proofKind}
        prove={passkey.prove}
        onOpenChange={setPasswordOpen}
        onDone={reload}
      />

      <AccountPasskeyProofDialog
        kind={removingPassword ? "password" : undefined}
        purpose="change"
        prove={passkey.prove}
        onProof={removePasswordWith}
        onClose={() => setRemovingPassword(false)}
      />

      <AccountPasskeyProofDialog
        kind={linking && proofKind !== "none" ? proofKind : undefined}
        purpose="change"
        prove={passkey.prove}
        onProof={(proof) => link.run(linking!, proof)}
        onClose={() => setLinking(undefined)}
      />

      <AccountRecoveryCodesDialog
        codes={newCodes}
        onClose={() => setNewCodes(undefined)}
      />

      <AccountMfaDialog
        open={mfaOpen}
        proof={proofKind}
        prove={passkey.prove}
        onOpenChange={setMfaOpen}
        onDone={async () => {
          await reloadMfa();
        }}
      />

      <AccountDeleteDialog
        open={deleteOpen}
        hasPassword={hasPassword}
        onOpenChange={setDeleteOpen}
        warning={props.deleteWarning}
        onDeleted={() => auth.logout()}
      />
    </AccountPage>
  );
};
