import { Button } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { Ban } from "lucide-react";

import { displayName } from "../../../../schemas/displayName.ts";
import { useBlockedUsers } from "../../hooks/useBlockedUsers.ts";
import type { UserCardActionProps } from "../../registries/UserCardActionRegistry.ts";

export interface UserCardBlockActionProps extends UserCardActionProps {}

/**
 * Block or unblock, at the foot of another person's card (#Q6166). In every
 * project, Chat on or off: a mention in a comment reaches people too.
 */
const UserCardBlockAction = (props: UserCardBlockActionProps) => {
  const { tr } = useI18n();
  const blocks = useBlockedUsers();

  if (!props.me || props.user.id === props.me || !blocks.items) return null;

  const blocked = blocks.isBlocked(props.user.id);
  const name = displayName(props.user, props.user.id);

  const toggle = async () => {
    const done = await (blocked
      ? blocks.unblock(props.user.id, name)
      : blocks.block(props.user.id, name));
    if (done) props.close();
  };

  return (
    <Button
      type="button"
      variant="outlined"
      intent={blocked ? undefined : "danger"}
      size="sm"
      className="w-full"
      loading={blocks.busy}
      data-testid="user-card-block"
      onClick={() => void toggle()}
    >
      <Ban className="size-3.5" aria-hidden />
      {tr(blocked ? "block.undo" : "block.action")}
    </Button>
  );
};

export default UserCardBlockAction;
