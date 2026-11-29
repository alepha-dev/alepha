/**
 * The e-mail a persona signs in with (#Q4598, review decision 14): its
 * `demoAccount` when that is an e-mail, else
 * `persona-<number>.<project slug>@personas.invalid`.
 *
 * `.invalid` is reserved (RFC 2606), so no mail ever leaves for the default.
 * Browser-safe: the persona page shows it, the ticket (#Q4599) and the
 * snapshot (#Q4605) carry it.
 */
export class PersonaEmail {
  public static readonly DOMAIN = "personas.invalid";

  public static of(
    persona: { number: number; demoAccount?: string | null },
    projectSlug: string,
  ): string {
    const account = persona.demoAccount?.trim();
    if (account && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(account)) {
      return account.toLowerCase();
    }
    const slug =
      projectSlug
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, "-")
        .replace(/^-+|-+$/g, "") || "project";
    return `persona-${persona.number}.${slug}@${PersonaEmail.DOMAIN}`;
  }
}
