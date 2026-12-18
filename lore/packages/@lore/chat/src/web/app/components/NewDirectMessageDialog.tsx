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

export interface NewDirectMessageDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Project members other than the signed-in reader.
   */
  members: ProjectUser[];
  /**
   * Opens or resumes the direct room with the picked member; resolves `true`
   * when opened so the dialog closes.
   */
  onPick: (userId: string) => Promise<boolean>;
  busy: boolean;
}

/**
 * The Direct messages group's `+` (#Q5589): pick a project member to open or
 * resume a direct conversation.
 */
const NewDirectMessageDialog = (props: NewDirectMessageDialogProps) => {
  const { tr, l } = useI18n();
  const form = useForm(
    {
      schema: roomInviteFormSchema,
      initialValues: { userId: undefined },
      handler: async (values) => {
        if (values.userId && (await props.onPick(values.userId))) {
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
          <DialogTitle>{tr("chat.direct.new.title")}</DialogTitle>
        </DialogHeader>
        {props.members.length === 0 ? (
          <>
            <p className="text-muted-foreground text-sm">
              {tr("chat.direct.new.empty")}
            </p>
            <DialogFooter>
              <Button
                type="button"
                variant="minimal"
                onClick={() => props.onOpenChange(false)}
              >
                {tr("chat.room.new.cancel")}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <form
            {...form.props}
            className="flex flex-col gap-3"
            data-testid="chat-new-direct-form"
          >
            <Control
              input={form.input.userId}
              label={tr("chat.direct.new.member")}
              select
              icon={null}
              triggerClassName="w-full"
              data-testid="chat-new-direct-member"
              items={props.members.map((user) => ({
                value: user.id,
                label: displayName(user),
                icon: (
                  <UserAvatar public user={user} className="size-5" alt="" />
                ),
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
                {tr("chat.direct.new.submit")}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
};

export default NewDirectMessageDialog;
