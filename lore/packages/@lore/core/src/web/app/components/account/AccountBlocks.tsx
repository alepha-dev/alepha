import { Button, UserAvatar } from "@alepha/ui";
import { AccountPage } from "@alepha/ui/account";
import { SettingsRow, SettingsSection } from "@alepha/ui/settings";
import { useI18n } from "alepha/react/i18n";

import { displayName } from "../../../../schemas/displayName.ts";
import { useBlockedUsers } from "../../hooks/useBlockedUsers.ts";
import LoreEmptyState from "../shared/LoreEmptyState.tsx";

/**
 * The people this account blocked (#Q6166), and where one is unblocked who
 * shares no project with it any more.
 */
const AccountBlocks = () => {
  const { tr, l } = useI18n();
  const blocks = useBlockedUsers();

  if (!blocks.items) return null;

  return (
    <AccountPage variant="form">
      {blocks.items.length === 0 ? (
        <LoreEmptyState
          mood="calm"
          title={tr("account.blocks.empty")}
          description={tr("account.blocks.empty.description")}
        />
      ) : (
        <SettingsSection
          title={tr("account.blocks.title")}
          description={tr("account.blocks.description")}
        >
          {blocks.items.map((person) => {
            const name = displayName(person, person.id);
            return (
              <SettingsRow
                key={person.id}
                label={
                  <span
                    className="flex min-w-0 items-center gap-2"
                    data-testid="blocked-user"
                  >
                    <UserAvatar
                      public
                      user={person}
                      alt=""
                      className="size-6 shrink-0"
                    />
                    <span className="truncate">{name}</span>
                  </span>
                }
                description={tr("account.blocks.since", {
                  args: [l(person.blockedAt, { date: "ll" })],
                })}
              >
                <Button
                  type="button"
                  variant="outlined"
                  size="sm"
                  disabled={blocks.busy}
                  aria-label={tr("block.undo.of", { args: [name] })}
                  onClick={() => void blocks.unblock(person.id, name)}
                >
                  {tr("block.undo")}
                </Button>
              </SettingsRow>
            );
          })}
        </SettingsSection>
      )}
    </AccountPage>
  );
};

export default AccountBlocks;
