import { Button } from "@alepha/ui";
import {
  canInProject,
  currentProjectAtom,
  hasCapability,
  type UserCardActionProps,
} from "@lore/core/web";
import {
  useAction,
  useClient,
  useQuery,
  useQueryClient,
  useStore,
} from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import { MessageSquare } from "lucide-react";

import type { ChatRoomController } from "../../../api/controllers/ChatRoomController.ts";

export interface UserCardDirectMessageActionProps extends UserCardActionProps {}

/**
 * Footer action registered on `UserCardActionRegistry` by `ChatShell`
 * (#Q5616): opens or resumes a direct message room with another project member
 * when Chat is enabled and the caller holds `chat:write`.
 */
const UserCardDirectMessageAction = (
  props: UserCardDirectMessageActionProps,
) => {
  const { tr } = useI18n();
  const router = useRouter();
  const queries = useQueryClient();
  const roomsApi = useClient<ChatRoomController>();
  const [project] = useStore(currentProjectAtom);

  const eligible =
    !!project &&
    hasCapability(project, "chat") &&
    canInProject(project, "chat:read") &&
    canInProject(project, "chat:write") &&
    !!props.me &&
    props.user.id !== props.me;

  const projectId = project?.id ?? 0;
  const projectSlug = project?.slug ?? "";

  const candidates = useQuery(
    {
      key: ["chat-direct-candidates", projectId],
      staleTime: [1, "minute"],
      enabled: eligible && projectId > 0,
      handler: () =>
        roomsApi.listChatDirectCandidates({ params: { projectId } }),
      onError: () => {},
    },
    [roomsApi, projectId, eligible],
  );

  const openDirect = useAction<[], void>(
    {
      handler: async () => {
        if (!projectId || !projectSlug) return;
        const room = await roomsApi.openDirectChatRoom({
          params: { projectId },
          body: { userId: props.user.id },
        });
        queries.invalidate(["chat-rooms", projectId]);
        props.close();
        await router.push("projectChatRoom", {
          params: { projectSlug, room: room.name },
        });
      },
    },
    [
      roomsApi,
      projectId,
      projectSlug,
      props.user.id,
      props.close,
      queries,
      router,
    ],
  );

  if (!eligible) return null;
  if (!candidates.data || !candidates.data.userIds.includes(props.user.id)) {
    return null;
  }

  return (
    <Button
      type="button"
      variant="outlined"
      size="sm"
      className="w-full"
      loading={openDirect.loading}
      data-testid="user-card-direct-message"
      onClick={() => void openDirect.run()}
    >
      <MessageSquare className="size-3.5" aria-hidden />
      {tr("chat.userCard.directMessage")}
    </Button>
  );
};

export default UserCardDirectMessageAction;
