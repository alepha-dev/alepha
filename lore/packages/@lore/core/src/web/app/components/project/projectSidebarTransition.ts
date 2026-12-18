export interface ProjectSidebarTransitionState {
  projectId: number;
  modeKey: string;
  modeOrder: number;
  direction: "forward" | "backward" | undefined;
}

/**
 * Pure next-state reducer for `ProjectView`'s directional sidebar mode slide
 * (#Q5619). Initial mount, intra-mode navigation, `leaving` frames, and
 * project switches produce no animation (`direction: undefined`); switching
 * between modes within the same project derives `"forward"` / `"backward"`
 * from declared mode order.
 */
export const nextProjectSidebarTransition = (
  previous: ProjectSidebarTransitionState,
  input: {
    leaving: boolean;
    projectId: number | undefined;
    modeKey: string;
    modeOrder: number;
  },
): ProjectSidebarTransitionState => {
  if (input.leaving || !input.projectId) {
    return previous;
  }
  if (input.projectId !== previous.projectId) {
    return {
      projectId: input.projectId,
      modeKey: input.modeKey,
      modeOrder: input.modeOrder,
      direction: undefined,
    };
  }
  if (input.modeKey !== previous.modeKey) {
    return {
      projectId: input.projectId,
      modeKey: input.modeKey,
      modeOrder: input.modeOrder,
      direction: input.modeOrder >= previous.modeOrder ? "forward" : "backward",
    };
  }
  return previous;
};
