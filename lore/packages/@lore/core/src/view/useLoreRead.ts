import { useMcpApp } from "alepha/mcp/view";
import { useEffect, useRef, useState } from "react";

import {
  LoreReadLoop,
  type LoreReadPace,
  type LoreReadState,
} from "./LoreReadLoop.ts";
import { resultSentence } from "./resultSentence.ts";
import { type LoreCall, useLoreCall } from "./useLoreCall.ts";

export interface UseLoreReadOptions<Result, Data> {
  /**
   * Reads what the view shows, from the id the tool's result holds. Nothing
   * else of that result is to be trusted: the host keeps it, and mounts the
   * view again from it days later.
   */
  read: (call: LoreCall, result: Result) => Promise<Data>;
  /**
   * When to read again, from what was just read.
   */
  pace: (data: Data) => LoreReadPace;
}

/**
 * What a view shows, in the order `LoreView` looks at it.
 */
export interface LoreRead<Data> extends LoreReadState<Data> {
  /**
   * Why the tool's own call gave nothing to read: Lore refused it, or it was
   * cancelled.
   */
  refusal?: string;
  /**
   * Read now, after the read that is going if there is one.
   */
  refresh: () => Promise<void>;
}

/**
 * Reads what a view shows once the tool's result is in, and keeps it fresh:
 * {@link LoreReadLoop} says when. A call Lore refused, or one that was
 * cancelled, reads nothing.
 */
export const useLoreRead = <Result, Data>(
  options: UseLoreReadOptions<Result, Data>,
): LoreRead<Data> => {
  const { result, cancelled } = useMcpApp();
  const call = useLoreCall();
  const latest = useRef(options);
  latest.current = options;
  const loop = useRef<LoreReadLoop<Data>>(undefined);
  const [state, setState] = useState<LoreReadState<Data>>({});

  const refusal = result?.isError
    ? (resultSentence(result) ?? "Lore refused this call.")
    : !result && cancelled !== undefined
      ? `This call was cancelled: ${cancelled}`
      : undefined;
  const readable = result && !result.isError ? result : undefined;

  useEffect(() => {
    if (!readable) return;
    const started = new LoreReadLoop<Data>({
      read: () =>
        latest.current.read(call, readable.structuredContent as Result),
      pace: (data) => latest.current.pace(data),
      onChange: setState,
    });
    loop.current = started;
    started.start();
    return () => started.stop();
  }, [readable, call]);

  return {
    ...state,
    ...(refusal === undefined ? {} : { refusal }),
    refresh: async () => loop.current?.refresh(),
  };
};
