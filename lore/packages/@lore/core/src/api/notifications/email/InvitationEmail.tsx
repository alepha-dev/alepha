import type { LoreEmailRenderContext } from "./LoreEmail.ts";
import { LoreEmailButton } from "./LoreEmailButton.tsx";
import { LoreEmailCallout } from "./LoreEmailCallout.tsx";
import { LoreEmailHeading } from "./LoreEmailHeading.tsx";
import { LoreEmailLayout } from "./LoreEmailLayout.tsx";
import { LoreEmailText } from "./LoreEmailText.tsx";

export interface InvitationEmailProps extends LoreEmailRenderContext {
  projectTitle: string;
  inviterName: string;
  invitedEmail: string;
  acceptUrl: string;
  expiresInDays: number;
}

/**
 * Project invitation email rendered on `LoreEmailLayout` (#Q5406).
 *
 * Security: `acceptUrl` appears only in the CTA button — never in `<Preview>`
 * (which mail clients show unauthenticated on lock screens and in summaries).
 */
export const InvitationEmail = (props: InvitationEmailProps) => {
  const days =
    props.expiresInDays === 1 ? "1 day" : `${props.expiresInDays} days`;

  return (
    <LoreEmailLayout
      baseUrl={props.baseUrl}
      preview={`${props.inviterName} invited you to join ${props.projectTitle} on Lore.`}
      badge={{ tone: "neutral", label: "Invitation" }}
    >
      <LoreEmailHeading>Join {props.projectTitle} on Lore</LoreEmailHeading>
      <LoreEmailText>
        <strong className="lore-text">{props.inviterName}</strong> has invited
        you to join <strong className="lore-text">{props.projectTitle}</strong>{" "}
        on Lore.
      </LoreEmailText>
      <LoreEmailButton href={props.acceptUrl}>
        Accept invitation →
      </LoreEmailButton>
      <LoreEmailCallout tone="neutral" style={{ marginTop: "20px" }}>
        This invitation is bound to{" "}
        <strong className="lore-text">{props.invitedEmail}</strong>. If you
        already have a Lore account with that address, the link will take you to
        sign in. This invitation expires in {days}.
      </LoreEmailCallout>
    </LoreEmailLayout>
  );
};
