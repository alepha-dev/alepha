import { Skeleton } from "../core/Skeleton.tsx";

/**
 * Where a stored conversation's transcript will be, while it loads: a
 * question, an answer, a shorter question and a shorter answer, laid out as
 * the messages are (user bubbles at the end, answers at the start).
 */
export const AiChatThreadSkeleton = () => (
  <div
    data-testid="ai-chat-skeleton"
    aria-hidden="true"
    className="flex flex-col gap-3"
  >
    <Skeleton className="ms-10 h-9 w-2/5 self-end rounded-2xl rounded-ee-md" />
    <div className="me-4 flex flex-col gap-2 self-stretch">
      <Skeleton className="h-3.5 w-11/12" />
      <Skeleton className="h-3.5 w-4/5" />
      <Skeleton className="h-3.5 w-3/5" />
    </div>
    <Skeleton className="ms-10 h-9 w-1/3 self-end rounded-2xl rounded-ee-md" />
    <div className="me-4 flex flex-col gap-2 self-stretch">
      <Skeleton className="h-3.5 w-5/6" />
      <Skeleton className="h-3.5 w-2/3" />
    </div>
  </div>
);
