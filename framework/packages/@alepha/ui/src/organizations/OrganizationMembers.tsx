import type {
  MemberController,
  OrganizationInvitation,
  OrganizationInvitationController,
  OrganizationMemberResource,
  OrganizationRankController,
  OrganizationRankResource,
} from "alepha/api/organizations";
import { useAction, useClient, useQuery } from "alepha/react";
import { useAuth } from "alepha/react/auth";
import { useI18n } from "alepha/react/i18n";
import {
  ArrowRightLeft,
  LogOut,
  Mail,
  Plus,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "../core/Badge.tsx";
import { Button } from "../core/Button.tsx";
import TimeAgo from "../core/TimeAgo.tsx";
import { useDialog } from "../core/useDialog.tsx";
import { userDisplayName } from "../core/userInitials.ts";
import { useToast } from "../core/useToast.tsx";
import { cn } from "../core/utils.ts";
import { DataTable } from "../table/DataTable.tsx";
import type {
  DataTableFilterFields,
  RowActionEntry,
} from "../table/dataTableTypes.ts";
import { OrganizationInviteDialog } from "./OrganizationInviteDialog.tsx";
import { OrganizationMemberIdentity } from "./OrganizationMemberIdentity.tsx";
import { OrganizationMemberRankPicker } from "./OrganizationMemberRankPicker.tsx";
import { OrganizationTransferOwnershipDialog } from "./OrganizationTransferOwnershipDialog.tsx";
import { useRevokeOrganizationInvitation } from "./useRevokeOrganizationInvitation.ts";

export interface OrganizationMembersProps {
  organizationId: string;
  can: (permission: string) => boolean;
  onLeft?: () => void | Promise<void>;
  /**
   * Draws the table without its own frame, for a page the table fills. See
   * `DataTable`'s `flat`.
   */
  flat?: boolean;
  /**
   * Classes on the table, such as a height to fill.
   */
  className?: string;
}

/**
 * A row of the table: somebody who is in, or somebody invited.
 */
type OrganizationMemberRow =
  | { id: string; kind: "member"; member: OrganizationMemberResource }
  | { id: string; kind: "invitation"; invitation: OrganizationInvitation };

const filterFields = {
  search: { preset: "search" },
} satisfies DataTableFilterFields;

/**
 * An organization's members in a table: who, and their rank, changed in the
 * row by a member who may (`member:manage`). For that member the pending
 * invitations are rows too, after the members, marked as invited with their
 * expiry and revocable from their menu.
 *
 * The rank shows once per row (#Q3783), in its own column: the picker where
 * it can be changed, a badge anywhere else.
 */
export const OrganizationMembers = (props: OrganizationMembersProps) => {
  const membersApi = useClient<MemberController>();
  const ranksApi = useClient<OrganizationRankController>();
  const invitationsApi = useClient<OrganizationInvitationController>();
  const auth = useAuth();
  const dialog = useDialog();
  const toaster = useToast();
  const { tr } = useI18n();
  const [rankBusy, setRankBusy] = useState(false);
  const [invitationBusy, setInvitationBusy] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [transferBusy, setTransferBusy] = useState(false);
  const [transferTarget, setTransferTarget] = useState<
    { userId: string; name: string } | undefined
  >();
  const revoke = useRevokeOrganizationInvitation();
  const canManage = props.can("member:manage");
  const canInvite = props.can("invitation:create");

  const membersQuery = useQuery(
    {
      key: ["organization-members", props.organizationId],
      handler: () =>
        membersApi.getOrganizationMembers({
          params: { organizationId: props.organizationId },
        }),
    },
    [membersApi, props.organizationId],
  );
  const ranksQuery = useQuery(
    {
      key: ["organization-ranks", props.organizationId],
      enabled: canManage,
      handler: () =>
        ranksApi.getOrganizationRanks({
          params: { organizationId: props.organizationId },
        }),
      onError: () => {},
    },
    [ranksApi, props.organizationId, canManage],
  );
  const invitationsQuery = useQuery(
    {
      key: ["organization-invitations", props.organizationId],
      enabled: canManage,
      handler: () =>
        invitationsApi.getOrganizationInvitations({
          params: { organizationId: props.organizationId },
        }),
      onError: () => {},
    },
    [invitationsApi, props.organizationId, canManage],
  );

  const memberName = (member: OrganizationMemberResource) =>
    member.user.username || member.user.email || member.user.id.slice(0, 8);

  const remove = useAction<[OrganizationMemberResource], void>(
    {
      handler: async (_ctx, member) => {
        const name = memberName(member);
        const confirmed = await dialog.confirm({
          title: tr("organizations.members.removeTitle", {
            default: "Remove $1?",
            args: [name],
          }),
          description: tr("organizations.members.removeDescription", {
            default:
              "This person will immediately lose access to the organization.",
          }),
          confirmLabel: tr("organizations.members.remove", {
            default: "Remove",
          }),
          cancelLabel: tr("organizations.members.cancel", {
            default: "Cancel",
          }),
          destructive: true,
        });
        if (!confirmed) return;
        await membersApi.removeOrganizationMember({
          params: {
            organizationId: props.organizationId,
            userId: member.userId,
          },
        });
        await membersQuery.refetch();
        toaster.success(
          tr("organizations.members.removed", { default: "Member removed" }),
        );
      },
    },
    [dialog, membersApi, membersQuery, props.organizationId, toaster, tr],
  );

  const leave = useAction<[], void>(
    {
      handler: async () => {
        const confirmed = await dialog.confirm({
          title: tr("organizations.members.leaveTitle", {
            default: "Leave this organization?",
          }),
          description: tr("organizations.members.leaveDescription", {
            default: "You will immediately lose access to this organization.",
          }),
          confirmLabel: tr("organizations.members.leave", { default: "Leave" }),
          cancelLabel: tr("organizations.members.cancel", {
            default: "Cancel",
          }),
          destructive: true,
        });
        if (!confirmed) return;
        await membersApi.leaveOrganization({
          params: { organizationId: props.organizationId },
        });
        toaster.success(
          tr("organizations.members.left", { default: "Organization left" }),
        );
        await props.onLeft?.();
      },
    },
    [dialog, membersApi, props.organizationId, props.onLeft, toaster, tr],
  );

  const members = membersQuery.data ?? [];
  const ranks = (ranksQuery.data?.items ?? []) as OrganizationRankResource[];
  const invitations = invitationsQuery.data ?? [];
  const mine = members.find((member) => member.userId === auth.user?.id);
  const busy =
    remove.loading ||
    leave.loading ||
    revoke.loading ||
    rankBusy ||
    invitationBusy ||
    transferBusy;
  const amOwner = mine?.rank === "owner";

  const rows: OrganizationMemberRow[] = [
    ...members.map((member) => ({
      id: member.id,
      kind: "member" as const,
      member,
    })),
    ...(canManage ? invitations : []).map((invitation) => ({
      id: invitation.id,
      kind: "invitation" as const,
      invitation,
    })),
  ];

  const nameOf = (row: OrganizationMemberRow) =>
    row.kind === "member"
      ? userDisplayName(row.member.user) || row.member.user.id
      : row.invitation.email;

  const rankName = (row: OrganizationMemberRow) => {
    const key =
      (row.kind === "member" ? row.member.rank : row.invitation.rank) ??
      "member";
    return (
      ranks.find((rank) => rank.key === key)?.name ??
      (row.kind === "member" ? row.member.rankName : undefined) ??
      key
    );
  };

  const runRevoke = async (invitation: OrganizationInvitation) => {
    const revoked = await revoke.revoke(
      props.organizationId,
      invitation.id,
      invitation.email,
    );
    if (revoked.ok) await invitationsQuery.refetch();
  };

  const rowActions = (
    row: OrganizationMemberRow,
  ): RowActionEntry<OrganizationMemberRow>[] => {
    if (row.kind === "invitation") {
      if (!revoke.can) return [];
      return [
        {
          label: tr("organizations.invitations.revoke", { default: "Revoke" }),
          icon: X,
          destructive: true,
          disabled: () => busy,
          onClick: () => runRevoke(row.invitation),
        },
      ];
    }
    const { member } = row;
    if (!canManage || member.rank === "owner") return [];
    return [
      ...(amOwner
        ? [
            {
              label: tr("organizations.transfer.action", {
                default: "Transfer ownership",
              }),
              icon: ArrowRightLeft,
              disabled: () => busy,
              onClick: () =>
                setTransferTarget({
                  userId: member.userId,
                  name: memberName(member),
                }),
            },
          ]
        : []),
      {
        label: tr("organizations.members.remove", { default: "Remove" }),
        icon: Trash2,
        destructive: true,
        disabled: () => busy,
        onClick: () => remove.run(member),
      },
    ];
  };

  return (
    <>
      <DataTable<OrganizationMemberRow, typeof filterFields>
        className={cn("min-h-0 flex-1", props.className)}
        flat={props.flat}
        data={rows}
        query={membersQuery}
        rowKey={(row) => row.id}
        defaultSize={100}
        hideColumnPicker
        filters={{ fields: filterFields }}
        filter={(row, values) => {
          const search = values.search?.trim().toLowerCase();
          if (!search) return true;
          const email =
            row.kind === "member" ? row.member.user.email : undefined;
          const username =
            row.kind === "member" ? row.member.user.username : undefined;
          return [nameOf(row), username, email].some((text) =>
            text?.toLowerCase().includes(search),
          );
        }}
        emptyState={{
          icon: Users,
          title: tr("organizations.members.empty", { default: "No members" }),
        }}
        toolbar={
          mine && mine.rank !== "owner" ? (
            <Button
              variant="outlined"
              size="sm"
              className="h-9 px-3"
              disabled={busy}
              loading={leave.loading}
              onClick={() => void leave.run()}
            >
              <LogOut className="size-4" />
              {tr("organizations.members.leave", { default: "Leave" })}
            </Button>
          ) : undefined
        }
        actions={
          canInvite
            ? [
                {
                  icon: Plus,
                  label: tr("organizations.invitations.invite", {
                    default: "Invite member",
                  }),
                  primary: true,
                  disabled: busy,
                  onClick: () => setInviteOpen(true),
                },
              ]
            : undefined
        }
        rowActions={rowActions}
        columns={{
          member: {
            label: tr("organizations.members.member", { default: "Member" }),
            mobile: "title",
            sortable: true,
            sortValue: (row) => nameOf(row).toLowerCase(),
            cell: (row) =>
              row.kind === "member" ? (
                <OrganizationMemberIdentity
                  member={row.member}
                  showRank={false}
                />
              ) : (
                // No `opacity-80` on the row: it took the muted "Expires"
                // line to 3.5:1, under WCAG 1.4.3 (#Q3487). The mail avatar
                // and the badge already say they are only invited.
                <div
                  className="flex min-w-0 items-center gap-3"
                  data-testid="invitation-identity"
                >
                  <div className="bg-muted flex size-9 shrink-0 items-center justify-center rounded-full">
                    <Mail className="size-4" aria-hidden />
                  </div>
                  <div className="flex min-w-0 flex-col">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium">
                        {row.invitation.email}
                      </span>
                      <Badge variant="outline">
                        {tr("organizations.members.invited", {
                          default: "Invited",
                        })}
                      </Badge>
                    </div>
                    <span className="text-muted-foreground text-xs">
                      {tr("organizations.invitations.expires", {
                        default: "Expires",
                      })}{" "}
                      <TimeAgo value={row.invitation.expiresAt} />
                    </span>
                  </div>
                </div>
              ),
          },
          rank: {
            label: tr("organizations.members.rank", { default: "Rank" }),
            mobile: "badge",
            cell: (row) =>
              row.kind === "member" && canManage ? (
                <OrganizationMemberRankPicker
                  organizationId={props.organizationId}
                  userId={row.member.userId}
                  rank={row.member.rank}
                  ranks={ranks}
                  self={row.member.userId === auth.user?.id}
                  canAssign
                  onBusyChange={setRankBusy}
                  onAssigned={async () => {
                    await membersQuery.refetch();
                  }}
                />
              ) : (
                <Badge
                  variant={
                    row.kind === "member" && row.member.rank === "owner"
                      ? "default"
                      : "secondary"
                  }
                >
                  {rankName(row)}
                </Badge>
              ),
          },
        }}
      />
      <OrganizationInviteDialog
        organizationId={props.organizationId}
        ranks={ranks}
        open={inviteOpen}
        onOpenChange={setInviteOpen}
        onBusyChange={setInvitationBusy}
        onInvited={async () => {
          if (canManage) await invitationsQuery.refetch();
        }}
      />
      <OrganizationTransferOwnershipDialog
        organizationId={props.organizationId}
        target={transferTarget}
        ranks={ranks}
        onBusyChange={setTransferBusy}
        onOpenChange={(open) => {
          if (!open) setTransferTarget(undefined);
        }}
        onTransferred={async () => {
          setTransferTarget(undefined);
          await Promise.all([membersQuery.refetch(), ranksQuery.refetch()]);
        }}
      />
    </>
  );
};
