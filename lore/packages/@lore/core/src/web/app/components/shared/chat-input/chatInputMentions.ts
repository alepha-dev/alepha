import {
  mentionPattern,
  resolveMentionCapture,
} from "../../../services/mentions.ts";

/**
 * One run of the composer's text: plain, a mention (`@handle`), or a Lore
 * reference (`#Q12`, `#F7`, `#E3`) the sent message will draw as a pill.
 */
export interface ComposerSegment {
  text: string;
  mention: boolean;
  reference?: boolean;
}

const REFERENCE_PATTERN = /(^|[\s(])(#(?:Q|F|E)\d+)\b/g;

// alepha-allow no-module-code: a plain helper module the chat input imports directly, not a DI service: no container builds it, so there is nothing to substitute
/**
 * The composer's text cut where a mention or reference starts and ends (#Q4867,
 * #Q5422), by the rule `chatMarkdown` applies once it is sent: code spans,
 * fenced blocks, `[[...]]` and a link's target are held out, and an `@handle`
 * counts only when it names one of `handles`, a full stop or hyphen after it
 * left out. An email or a stray `@` stays plain. When `highlightReferences` is
 * on, `#Q<n>`, `#F<n>` and `#E<n>` are marked too. The segments join back to
 * `text` exactly, so the backdrop wraps as the textarea does.
 */
export const composerSegments = (
  text: string,
  handles: string[],
  highlightReferences = false,
): ComposerSegment[] => {
  const members = handles.map((name) => ({ name }));
  const out: ComposerSegment[] = [];
  const push = (part: string, mention: boolean, reference = false) => {
    if (!part) return;
    const last = out[out.length - 1];
    if (
      last &&
      last.mention === mention &&
      Boolean(last.reference) === reference &&
      !mention &&
      !reference
    ) {
      last.text += part;
    } else {
      out.push(
        reference
          ? { text: part, mention, reference }
          : { text: part, mention },
      );
    }
  };
  const pushWithRefs = (part: string) => {
    if (!part) return;
    if (!highlightReferences) {
      push(part, false);
      return;
    }
    let at = 0;
    for (const match of part.matchAll(REFERENCE_PATTERN)) {
      const prefix = match[1] ?? "";
      const token = match[2] ?? "";
      const start = (match.index ?? 0) + prefix.length;
      const end = start + token.length;
      push(part.slice(at, start), false);
      push(part.slice(start, end), false, true);
      at = end;
    }
    push(part.slice(at), false);
  };
  text
    .split(/(```[\s\S]*?```|`[^`\n]*`|\[\[[^\]\n]*\]\]|\]\([^)\n]*\))/g)
    .forEach((segment, index) => {
      if (index % 2 === 1 || (members.length === 0 && !highlightReferences)) {
        push(segment, false);
        return;
      }
      if (members.length === 0) {
        pushWithRefs(segment);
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
        pushWithRefs(segment.slice(at, start));
        push(segment.slice(start, end), true);
        at = end;
      }
      pushWithRefs(segment.slice(at));
    });
  return out;
};
