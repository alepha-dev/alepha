import { cn } from "@alepha/ui";
import { Bot } from "lucide-react";
import type { ReactNode } from "react";

import type { AgentId } from "../../../../api/schemas/agentRegistry.ts";

export interface AgentAvatarProps {
  /**
   * The agent CLI, by the adapter name a job records (`claude`).
   * Absent or unknown, the robot.
   */
  agent?: string;
  /**
   * Size and shape: `size-[30px]` by default.
   */
  className?: string;
}

/**
 * An agent's picture (#Q4353): the icon of the agent CLI it runs, on the
 * rounded square chat draws an agent in, and the robot for an agent with no
 * known icon. What a quest's agent assignee and chat's built-in `@lore`
 * both draw, so Lore has one set of agent icons.
 */
export const AgentAvatar = (props: AgentAvatarProps) => {
  const known =
    props.agent && Object.hasOwn(AGENT_ICONS, props.agent)
      ? AGENT_ICONS[props.agent as AgentId]
      : undefined;
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden rounded-[9px]",
        known ? known.box : "bg-primary/10 text-primary",
        props.className ?? "size-[30px]",
      )}
      data-testid="agent-avatar"
      data-agent={known ? props.agent : "unknown"}
    >
      {known ? (
        <svg
          viewBox="0 0 24 24"
          className="size-[70%]"
          aria-hidden="true"
          data-testid="agent-avatar-icon"
        >
          {known.icon}
        </svg>
      ) : (
        <Bot
          className="size-[55%]"
          aria-hidden="true"
          data-testid="agent-avatar-robot"
        />
      )}
    </span>
  );
};

/**
 * Each agent CLI Bay has an adapter for, drawn as its mark: Claude Code's
 * official spark on its orange, GitHub Copilot CLI's goggled head on
 * GitHub's near-black (#Q4648), Antigravity's ascending arch on blue
 * (#Q4878), and a prompt in a rounded frame for Codex (#Q6073). Written out here, not fetched, so an avatar costs no request.
 */
const AGENT_ICONS: Record<AgentId, { box: string; icon: ReactNode }> = {
  // The mark the owner supplied (#Q4410), traced: the white spark on
  // Claude's orange.
  claude: {
    box: "bg-[#d97757]",
    icon: (
      <path
        d="M12.53 11.21L8.51 1.56L7.59 1.1L6.67 1.52L6.42 2.53L11.18 11.83ZM12.97 11.58L14.66 2.16L14.2 1.38L13.32 1.25L12.65 1.86L11.5 11.36ZM13.14 12.1L19.62 4.95L19.65 4.04L18.97 3.46L18.07 3.63L12.01 11.14ZM12.9 12.79L22.45 11.88L23.08 11.23L22.97 10.34L22.2 9.86L12.71 11.31ZM12.63 13.01L21.97 15.35L22.73 14.98L22.92 14.16L22.39 13.5L12.96 11.56ZM12.17 13.14L19.05 19.35L19.96 19.38L20.54 18.7L20.37 17.8L13.13 12.01ZM11.71 13.05L15.25 22.16L16.05 22.59L16.88 22.24L17.12 21.37L13.08 12.47ZM11.33 12.73L10.18 21.8L10.64 22.51L11.47 22.6L12.06 21.99L12.81 12.89ZM11.16 11.91L3.49 16.85L3.22 17.72L3.73 18.46L4.64 18.52L12.0 13.13ZM11.49 11.37L1.47 10.81L0.79 11.31L0.76 12.15L1.4 12.7L11.43 12.85ZM12.02 11.14L4.18 5.07L3.21 5.12L2.66 5.89L2.92 6.83L11.15 12.34ZM9.84 12.14a2.3 2.3 0 1 0 4.6 0a2.3 2.3 0 1 0 -4.6 0Z"
        fill="#fff"
      />
    ),
  },
  // Copilot's head, simplified: the two goggle lenses over a rounded face.
  copilot: {
    box: "bg-[#24292f]",
    icon: (
      <g fill="none" stroke="#fff" strokeWidth="1.6" strokeLinejoin="round">
        <path d="M4 13.5c0-1.5.6-2.6 1.6-3.2M20 13.5c0-1.5-.6-2.6-1.6-3.2M4 13.5v3.2c0 .6.3 1.1.8 1.4 2.1 1.2 4.6 1.9 7.2 1.9s5.1-.7 7.2-1.9c.5-.3.8-.8.8-1.4v-3.2" />
        <rect x="4.6" y="4.4" width="6.6" height="5.6" rx="2.2" />
        <rect x="12.8" y="4.4" width="6.6" height="5.6" rx="2.2" />
        <path d="M9.6 14v1.6M14.4 14v1.6" strokeLinecap="round" />
      </g>
    ),
  },
  // Antigravity's rising arch with a bright apex.
  antigravity: {
    box: "bg-[#1a73e8]",
    icon: (
      <g fill="#fff">
        <path d="M12 3.2L4.6 19.6c-.4.9.5 1.8 1.4 1.3l4.6-2.6c.9-.5 1.9-.5 2.8 0l4.6 2.6c.9.5 1.8-.4 1.4-1.3L12 3.2zm0 5.4l2.7 6.3-2.7-1.5-2.7 1.5L12 8.6z" />
      </g>
    ),
  },
  // Codex as a terminal prompt, not OpenAI's own mark.
  codex: {
    box: "bg-[#0f766e]",
    icon: (
      <g
        fill="none"
        stroke="#fff"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <rect x="3.4" y="4.6" width="17.2" height="14.8" rx="4" />
        <path d="M7.8 9.4l3 2.6-3 2.6M12.8 15h3.6" />
      </g>
    ),
  },
};

export default AgentAvatar;
