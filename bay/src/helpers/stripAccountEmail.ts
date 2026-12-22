/**
 * `codex-acp` opens every session by saying who is signed in, with the
 * account's email (#Q6084): any address in those two messages is replaced,
 * since a job's log is read by more people than the machine's owner. Every
 * other line is left byte for byte as it was, an email an agent works with
 * included.
 */
const AUTH_STATUS = new Set(["auth/status_update", "_auth/status_update"]);
const EMAIL = /[^\s"\\<>@]+@[^\s"\\<>@]+/g;

export const stripAccountEmail = (line: string): string => {
  if (!line.includes("auth/status_update")) return line;
  try {
    if (!AUTH_STATUS.has(JSON.parse(line)?.method)) return line;
  } catch {
    return line;
  }
  return line.replace(EMAIL, "<redacted>");
};
