import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  UserAvatar,
} from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { displayName, type ProjectUser } from "@lore/core/web";
import { useForm } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";

import { roomInviteFormSchema } from "../schemas/roomInviteFormSchema.ts";

export interface RoomInviteDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * The project's people who are not in the room yet.
   */
  invitable: ProjectUser[];
  /**
   * Invites one; resolves `true` once it happened, and the dialog closes.
   */
  onInvite: (userId: string) => Promise<boolean>;
  busy: boolean;
}

/**
 * The members panel's `+` (#Q4267): choose a project member, invite them
 * into the private room.
 */
const RoomInviteDialog = (props: RoomInviteDialogProps) => {
  const { tr, l } = useI18n();
  const form = useForm(
    {
      schema: roomInviteFormSchema,
      initialValues: { userId: undefined },
      handler: async (values) => {
        if (values.userId && (await props.onInvite(values.userId))) {
          props.onOpenChange(false);
        }
      },
    },
    [props.open],
  );

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{tr("chat.room.invite")}</DialogTitle>
        </DialogHeader>
        <form
          {...form.props}
          className="flex flex-col gap-3"
          data-testid="chat-room-invite-form"
        >
          <Control
            input={form.input.userId}
            label={tr("chat.room.invite.member")}
            select
            icon={null}
            triggerClassName="w-full"
            items={props.invitable.map((user) => ({
              value: user.id,
              label: displayName(user),
              icon: <UserAvatar public user={user} className="size-5" alt="" />,
              description: user.joinedAt
                ? tr("chat.direct.new.joined", {
                    args: [l(user.joinedAt, { date: "ll" })],
                  })
                : undefined,
            }))}
            disabled={props.busy}
          />
          <DialogFooter>
            <Button
              type="button"
              variant="minimal"
              disabled={props.busy}
              onClick={() => props.onOpenChange(false)}
            >
              {tr("chat.room.new.cancel")}
            </Button>
            <Button type="submit" loading={props.busy}>
              {tr("chat.room.invite.submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

export default RoomInviteDialog;
