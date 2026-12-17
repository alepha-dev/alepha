import { UserDockService } from "@lore/core/api";
import { projects } from "@lore/core/schemas";
import { $hook, $inject } from "alepha";
import { $repository } from "alepha/orm";

import { ChatMessageService } from "../services/ChatMessageService.ts";
import { ChatRoomService } from "../services/ChatRoomService.ts";

/**
 * A member who leaves the project, or is removed from it, leaves every room
 * of it (#E161, #Q3925): a private room must not outlive the membership that
 * gave access to it. Also registers the batched unread chat counter on the
 * dock service (#Q5394).
 */
export class ChatRoomHooks {
  protected readonly rooms = $inject(ChatRoomService);
  protected readonly messages = $inject(ChatMessageService);
  protected readonly dock = $inject(UserDockService);
  protected readonly projects = $repository(projects);

  constructor() {
    this.dock.registerChatUnread((projectIds, userId) =>
      this.messages.unreadCountsByProjects(projectIds, userId),
    );
  }

  protected readonly onMemberRemoved = $hook({
    on: "organization:member:removed",
    handler: async ({ organizationId, userId }) => {
      const project = await this.projects.findOne({
        where: { organizationId: { eq: organizationId } },
      });
      if (!project) {
        return;
      }
      await this.rooms.leaveProject(project.id, userId);
    },
  });
}
