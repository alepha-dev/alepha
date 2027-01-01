import {
  Alert,
  AlertDescription,
  Button,
  Card,
  CardContent,
  Skeleton,
} from "@alepha/ui/view";
import { CircleAlert, RotateCw } from "lucide-react";
import { type ReactNode, useState } from "react";

import type { LoreRead } from "./useLoreRead.ts";

export interface LoreViewProps<Data> {
  read: LoreRead<Data>;
  children: (data: Data) => ReactNode;
}

/**
 * The card every view of Lore is drawn in, and what it shows when it has
 * nothing of its own to: loading, Lore's refusal, a first read that failed.
 * A refresh that failed leaves the view as it was, with a line under it.
 */
export const LoreView = <Data,>(props: LoreViewProps<Data>) => {
  const { data, readAt, failure, refusal, refresh } = props.read;
  const [trying, setTrying] = useState(false);

  const tryAgain = async () => {
    setTrying(true);
    await refresh();
    setTrying(false);
  };

  const sentence = refusal ?? (data === undefined ? failure : undefined);
  if (sentence !== undefined) {
    return (
      <Card size="sm" className={CARD_CLASS}>
        <CardContent className="flex flex-col items-start gap-3">
          <Alert>
            <CircleAlert aria-hidden="true" />
            <AlertDescription className="break-words whitespace-pre-line">
              {sentence}
            </AlertDescription>
          </Alert>
          {refusal === undefined && (
            <Button
              size="sm"
              variant="outlined"
              loading={trying}
              onClick={tryAgain}
            >
              <RotateCw aria-hidden="true" />
              Try again
            </Button>
          )}
        </CardContent>
      </Card>
    );
  }

  if (data === undefined) {
    return (
      <Card size="sm" className={CARD_CLASS}>
        <CardContent
          className="flex flex-col gap-2"
          role="status"
          aria-label="Loading"
        >
          <Skeleton className="h-4 w-2/5" />
          <Skeleton className="h-3 w-3/5" />
        </CardContent>
      </Card>
    );
  }

  return (
    <Card size="sm" className={CARD_CLASS}>
      <CardContent className="flex flex-col gap-3">
        {props.children(data)}
        {failure !== undefined && readAt !== undefined && (
          <p className="text-muted-foreground text-xs">
            Read at {timeText(readAt)}, not since: {failure}
          </p>
        )}
      </CardContent>
    </Card>
  );
};

/**
 * The card fills its frame edge to edge, which cuts a line drawn outside it.
 */
const CARD_CLASS = "ring-inset";

const timeText = (at: number): string =>
  new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
