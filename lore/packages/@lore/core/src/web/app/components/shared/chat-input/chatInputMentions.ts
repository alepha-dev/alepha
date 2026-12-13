import {
  mentionPattern,
  resolveMentionCapture,
} from "../../../services/mentions.ts";

/**
 * One run of the composer's text: plain, or a mention the sent message will
 * draw as a pill.
 */
export interface ComposerSegment {
  text: string;
  mention: boolean;
}

// alepha-allow no-module-code: a plain helper module the chat input imports directly, not a DI service: no container builds it, so there is nothing to substitute
/**
 * The composer's text cut where a mention starts and ends (#Q4867), by the
 * rule `chatMarkdown` applies once it is sent: code spans, fenced blocks,
 * `[[...]]` and a link's target are held out, and an `@handle` counts only
 * when it names one of `handles`, a full stop or hyphen after it left out.
 * An email or a stray `@` stays plain. The segments join back to `text`
 * exactly, so the backdrop wraps as the textarea does.
 */
export const composerSegments = (
  text: string,
  handles: string[],
): ComposerSegment[] => {
  const members = handles.map((name) => ({ name }));
  const out: ComposerSegment[] = [];
  const push = (part: string, mention: boolean) => {
    if (!part) return;
    const last = out[out.length - 1];
    if (last && last.mention === mention && !mention) last.text += part;
    else out.push({ text: part, mention });
  };
  text
    .split(/(```[\s\S]*?```|`[^`\n]*`|\[\[[^\]\n]*\]\]|\]\([^)\n]*\))/g)
    .forEach((segment, index) => {
      if (index % 2 === 1 || members.length === 0) {
        push(segment, false);
        return;
      }
      let at = 0;
      for (const match of segment.matchAll(mentionPattern())) {
        const prefix = match[1] ?? "";
        const capture = match[2] ?? "";
        const resolved = resolveMentionCapture(capture, members);
        if (!resolved) continue;
        const start = (match.index ?? 0) + prefix.length;
        const end = start + 1 + resolved.handle.length;
        push(segment.slice(at, start), false);
        push(segment.slice(start, end), true);
        at = end;
      }
      push(segment.slice(at), false);
    });
  return out;
};
