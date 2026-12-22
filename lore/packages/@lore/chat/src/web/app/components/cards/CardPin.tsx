import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  useToast,
} from "@alepha/ui";
import type { ProjectDashboardController } from "@lore/core/api";
import { CardFormat, type StoredCard } from "@lore/core/schemas";
import { canInProject, currentProjectAtom } from "@lore/core/web";
import { useAction, useClient, useQuery, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Pin } from "lucide-react";
import { useState } from "react";

import type { ChatMessageController } from "../../../../api/controllers/ChatMessageController.ts";

export interface CardPinProps {
  projectId: number;
  roomId: string;
  messageId: string;
  cardIndex: number;
  card: StoredCard;
}

/**
 * Pin to dashboard (#Q5930), on a card a bot showed: pick one of the
 * project's dashboards, and the server copies the stored card there. Nothing
 * for a member who cannot change the project, nor on a card the server would
 * refuse: one that asks for an answer, holds a mockup, whose page stays with
 * its message, or a block unknown here.
 */
const CardPin = (props: CardPinProps) => {
  const { tr } = useI18n();
  const toaster = useToast();
  const [project] = useStore(currentProjectAtom);
  const chatApi = useClient<ChatMessageController>();
  const boardApi = useClient<ProjectDashboardController>();
  const [open, setOpen] = useState(false);
  // The dashboard picked: its button spins while the card is pinned.
  const [picked, setPicked] = useState<number | "first">();
  const allowed =
    project?.id === props.projectId &&
    canInProject(project, "project:update") &&
    CardFormat.narrow(props.card).blocks.every(
      (block) =>
        block.type !== "unknown" &&
        block.type !== "design" &&
        !CardFormat.INPUT_TYPES.has(block.type),
    );

  const boards = useQuery(
    {
      key: ["project-dashboards", props.projectId],
      enabled: allowed && open,
      handler: async () =>
        (
          await boardApi.listProjectDashboards({
            params: { projectId: props.projectId },
          })
        ).dashboards,
    },
    [boardApi, props.projectId, allowed, open],
  );

  const pin = useAction<[dashboard: { id?: number; name?: string }], void>(
    {
      handler: async (_context, dashboard) => {
        await chatApi.pinChatCard({
          params: {
            projectId: props.projectId,
            roomId: props.roomId,
            messageId: props.messageId,
            index: props.cardIndex,
          },
          body: dashboard.id !== undefined ? { dashboardId: dashboard.id } : {},
        });
        toaster.success(
          tr("chat.card.pin.done", {
            args: [dashboard.name ?? tr("chat.card.pin.default")],
          }),
        );
        setOpen(false);
      },
    },
    [chatApi, props.projectId, props.roomId, props.messageId, props.cardIndex],
  );

  if (!allowed) return null;

  return (
    <>
      <Button
        size="icon-xs"
        variant="minimal"
        className="text-muted-foreground"
        aria-label={tr("chat.card.pin")}
        title={tr("chat.card.pin")}
        data-testid="card-pin"
        onClick={() => setOpen(true)}
      >
        <Pin />
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{tr("chat.card.pin")}</DialogTitle>
            <DialogDescription>
              {tr("chat.card.pin.description")}
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-1">
            {(boards.data ?? []).map((dashboard, index) => (
              <Button
                key={dashboard.id ?? "first"}
                variant={index === 0 ? "solid" : "outlined"}
                className="justify-start"
                disabled={pin.loading}
                loading={pin.loading && picked === (dashboard.id ?? "first")}
                data-testid="card-pin-dashboard"
                onClick={() => {
                  setPicked(dashboard.id ?? "first");
                  void pin.run(dashboard).finally(() => setPicked(undefined));
                }}
              >
                {dashboard.name ?? tr("chat.card.pin.default")}
              </Button>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
};

export default CardPin;
