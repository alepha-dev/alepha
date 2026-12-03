import type { OrganizationInvitationController } from "alepha/api/organizations";
import { useAction, useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Building2, Check, Mail, X } from "lucide-react";
import { useState } from "react";

import { Badge } from "../core/Badge.tsx";
import { Button } from "../core/Button.tsx";
import TimeAgo from "../core/TimeAgo.tsx";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "../core/Tooltip.tsx";
import { useToast } from "../core/useToast.tsx";
import { DataTable } from "../table/DataTable.tsx";

export interface MyOrganizationInvitationsProps {
  load?: () => Promise<MyOrganizationInvitationItem[]>;
  accept?: (invitationId: string) => Promise<string>;
  decline?: (invitationId: string) => Promise<void>;
  onAccepted?: (organizationId: string) => void | Promise<void>;
  /**
   * Extra classes merged onto the table, typically `min-h-0 flex-1` when
   * the host frame gives it the height to fill.
   */
  className?: string;
}

export interface MyOrganizationInvitationItem {
  id: string;
  organizationId: string;
  organizationName?: string;
  email: string;
  /**
   * The rank the invitation grants on acceptance, when it names one.
   */
  rank?: string;
  /**
   * Who sent it, by name. The framework's own list carries only the
   * inviter's id, so the column shows a placeholder unless an application's
   * `load` resolves the name.
   */
  inviterName?: string;
  /**
   * When the invitation was sent.
   */
  createdAt?: string;
  /**
   * When it stops being acceptable.
   */
  expiresAt?: string;
}

/**
 * The invitations waiting for the signed-in user, as a `DataTable` with
 * Accept and Decline as icon buttons on each row. The dates and the inviter
 * carry a `priority`, so a narrow table sheds them before it scrolls.
 *
 * The list is unpaginated (`getMyOrganizationInvitations`, or the caller's
 * `load`), so the table is handed the array and pages it in memory. Both
 * verbs re-read the list, and every row's buttons are disabled while one
 * runs.
 *
 * It does not own the page frame: an account area wraps it in
 * `AccountPage variant="table"` (this module must not import `account`),
 * and passes `className="min-h-0 flex-1"` so the table fills it.
 */
export const MyOrganizationInvitations = (
  props: MyOrganizationInvitationsProps,
) => {
  const api = useClient<OrganizationInvitationController>();
  const toaster = useToast();
  const { tr } = useI18n();
  const invitations = useQuery(
    {
      key: ["my-organization-invitations"],
      handler: () =>
        props.load?.() ??
        (api.getMyOrganizationInvitations() as Promise<
          MyOrganizationInvitationItem[]
        >),
    },
    [api, props.load],
  );
  const accept = useAction<[invitationId: string], void>(
    {
      handler: async (_ctx, invitationId) => {
        const organizationId = props.accept
          ? await props.accept(invitationId)
          : (
              await api.acceptOrganizationInvitation({
                params: { invitationId },
              })
            ).organizationId;
        await invitations.refetch();
        toaster.success(
          tr("organizations.invitations.accepted", {
            default: "Invitation accepted",
          }),
        );
        await props.onAccepted?.(organizationId);
      },
    },
    [api, invitations, props.accept, props.onAccepted, toaster, tr],
  );
  const decline = useAction<[invitationId: string], void>(
    {
      handler: async (_ctx, invitationId) => {
        if (props.decline) {
          await props.decline(invitationId);
        } else {
          await api.declineOrganizationInvitation({
            params: { invitationId },
          });
        }
        await invitations.refetch();
        toaster.show(
          tr("organizations.invitations.declined", {
            default: "Invitation declined",
          }),
          "warning",
        );
      },
    },
    [api, invitations, props.decline, toaster, tr],
  );
  const items = invitations.data ?? [];
  const busy = invitations.loading || accept.loading || decline.loading;
  // The invitation whose Accept or Decline runs: that button spins.
  const [pendingId, setPendingId] = useState<string>();
  const acceptLabel = tr("organizations.invitations.accept", {
    default: "Accept",
  });
  const declineLabel = tr("organizations.invitations.decline", {
    default: "Decline",
  });
  const run = (action: typeof accept, invitationId: string) => {
    setPendingId(invitationId);
    void action.run(invitationId).finally(() => setPendingId(undefined));
  };

  return (
    <DataTable<MyOrganizationInvitationItem>
      className={props.className}
      data={items}
      rowKey={(invitation) => invitation.id}
      emptyState={{
        icon: Mail,
        title: tr("organizations.invitations.empty", {
          default: "You have no pending invitations.",
        }),
        description: tr("organizations.invitations.myDescription", {
          default: "Organizations that invited you to join.",
        }),
      }}
      columns={{
        /*
          The rank rides on the organization as a chip, and only when the
          invitation names one: its own column held a "-" most of the time.
          No "Pending" chip either: every row of this page is pending.
        */
        organizationName: {
          label: tr("organizations.invitations.colOrganization", {
            default: "Organization",
          }),
          sortable: true,
          sortValue: (invitation) =>
            invitation.organizationName ?? invitation.organizationId,
          cell: (invitation) => (
            <span
              className="flex min-w-0 items-center gap-2"
              data-testid="my-invitation-organization"
            >
              <Building2 className="text-muted-foreground size-4 shrink-0" />
              <span className="truncate font-medium">
                {invitation.organizationName ?? invitation.organizationId}
              </span>
              {invitation.rank ? (
                <Badge
                  variant="outline"
                  title={tr("organizations.invitations.colRank", {
                    default: "Rank",
                  })}
                  data-testid="my-invitation-rank"
                >
                  {invitation.rank}
                </Badge>
              ) : null}
            </span>
          ),
        },
        // "Sent to" is gone: on the reader's own invitations it is always
        // the reader's own address.
        inviterName: {
          label: tr("organizations.invitations.colInvitedBy", {
            default: "Invited by",
          }),
          priority: 3,
          cell: (invitation) =>
            invitation.inviterName ? (
              <span className="truncate text-sm">{invitation.inviterName}</span>
            ) : (
              <span className="text-muted-foreground text-xs">-</span>
            ),
        },
        createdAt: {
          label: tr("organizations.invitations.colInvitedAt", {
            default: "Invited",
          }),
          sortable: true,
          priority: 4,
          cell: (invitation) =>
            invitation.createdAt ? (
              <TimeAgo
                value={invitation.createdAt}
                className="text-muted-foreground text-xs whitespace-nowrap"
              />
            ) : (
              <span className="text-muted-foreground text-xs">-</span>
            ),
        },
        expiresAt: {
          label: tr("organizations.invitations.colExpires", {
            default: "Expires",
          }),
          sortable: true,
          priority: 2,
          cell: (invitation) =>
            invitation.expiresAt ? (
              <TimeAgo
                value={invitation.expiresAt}
                className="text-muted-foreground text-xs whitespace-nowrap"
              />
            ) : (
              <span className="text-muted-foreground text-xs">-</span>
            ),
        },
        /*
          Accept and Decline are the page's whole purpose, so they sit in the
          row rather than behind its "…" menu: one click, and visible without
          knowing where to look. Icon buttons named by a tooltip and an
          aria-label, so the row fits the settings dialog; Accept keeps the
          primary colour.
        */
        actions: {
          label: tr("organizations.invitations.actions", {
            default: "Invitation actions",
          }),
          align: "right",
          cell: (invitation) => (
            <TooltipProvider>
              <div className="flex justify-end gap-1">
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        variant="outlined"
                        size="icon-sm"
                        aria-label={declineLabel}
                        disabled={busy}
                        loading={decline.loading && pendingId === invitation.id}
                        onClick={() => run(decline, invitation.id)}
                      />
                    }
                  >
                    <X className="size-4" />
                  </TooltipTrigger>
                  <TooltipContent>{declineLabel}</TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        size="icon-sm"
                        aria-label={acceptLabel}
                        disabled={busy}
                        loading={accept.loading && pendingId === invitation.id}
                        onClick={() => run(accept, invitation.id)}
                      />
                    }
                  >
                    <Check className="size-4" />
                  </TooltipTrigger>
                  <TooltipContent>{acceptLabel}</TooltipContent>
                </Tooltip>
              </div>
            </TooltipProvider>
          ),
        },
      }}
    />
  );
};
