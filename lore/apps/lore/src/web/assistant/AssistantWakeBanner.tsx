import { Button } from "@alepha/ui";
import type { ChatAssistantController } from "@lore/chat/api";
import { currentProjectAtom } from "@lore/core/web";
import { useAction, useClient, useQuery, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { AlarmClock } from "lucide-react";

export interface AssistantWakeBannerProps {
  /**
   * The open session's room.
   */
  conversationId?: string;
  /**
   * Whether a turn runs: a bot asks its wake during one, so the banner reads
   * again when the turn ends.
   */
  busy?: boolean;
}

/**
 * The pending wake of an Agents session (#Q5803), above its composer: when
 * Lore will start the next turn on the member's behalf (a timer's time, or
 * the event it waits for) and the bot's note, with Cancel.
 */
const AssistantWakeBanner = (props: AssistantWakeBannerProps) => {
  const { tr, l } = useI18n();
  const [project] = useStore(currentProjectAtom);
  const api = useClient<ChatAssistantController>();
  const projectId = project?.id;
  const roomId = props.conversationId;
  const key = ["chat-session-wake", projectId, roomId, Boolean(props.busy)];
  const wakes = useQuery(
    {
      key,
      enabled: projectId !== undefined && Boolean(roomId),
      handler: () =>
        api.listChatSessionWakes({
          params: { projectId: projectId! },
          query: { roomId: roomId! },
        }),
      onError: () => {},
    },
    [api, projectId, roomId, props.busy],
  );
  const wake = wakes.data?.items?.[0];
  const cancel = useAction(
    {
      handler: async () => {
        if (!wake || projectId === undefined) return;
        await api.cancelChatSessionWake({
          params: { projectId, wakeId: wake.id },
        });
        await wakes.refetch();
      },
    },
    [api, projectId, wake?.id],
  );
  if (!wake) return null;

  const when =
    wake.kind === "timer" && wake.wakeAt
      ? tr("assistant.wake.pendingAt", {
          args: [l(wake.wakeAt, { date: "lll" })],
        })
      : tr("assistant.wake.pendingOn", {
          args: [
            [wake.subjectKind, wake.subjectId].filter(Boolean).join(" ") ||
              wake.event ||
              "",
          ],
        });

  return (
    <div
      data-testid="assistant-wake-banner"
      className="bg-hover-weak flex items-center gap-2 rounded-md px-2 py-1 text-xs"
    >
      <AlarmClock
        aria-hidden="true"
        className="text-muted-foreground size-3.5 shrink-0"
      />
      <span className="min-w-0 flex-1 truncate" title={wake.note}>
        <span className="font-medium" data-testid="assistant-wake-when">
          {when}
        </span>
        <span className="text-muted-foreground"> · {wake.note}</span>
      </span>
      <Button
        type="button"
        variant="minimal"
        size="sm"
        loading={cancel.loading}
        onClick={() => void cancel.run()}
        data-testid="assistant-wake-cancel"
      >
        {tr("assistant.wake.cancel")}
      </Button>
    </div>
  );
};

export default AssistantWakeBanner;
