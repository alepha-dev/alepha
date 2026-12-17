import {
  Body,
  Column,
  Container,
  Head,
  Hr,
  Html,
  Img,
  Preview,
  Row,
  Section,
} from "@react-email/components";
import type { CSSProperties, ReactNode } from "react";

import { LoreEmailBadge } from "./LoreEmailBadge.tsx";
import {
  LORE_EMAIL_COLORS,
  LORE_EMAIL_FONTS,
  LORE_EMAIL_STYLESHEET,
  type LoreEmailTone,
} from "./loreEmailTheme.ts";

export interface LoreEmailLayoutProps {
  /**
   * Document language written onto `<html lang>`. Defaults to `"en"`.
   */
  lang?: string;
  /**
   * Optional text direction written onto `<html dir>` (e.g. `"rtl"` for
   * Arabic or Hebrew emails).
   */
  dir?: "ltr" | "rtl";
  /**
   * Public base URL of the Lore instance, with trailing slashes stripped.
   * When empty, the logo `<img>` tags are omitted and the `LORE` wordmark
   * stands alone.
   */
  baseUrl: string;
  /**
   * Inbox preheader text shown beside the subject in mail clients.
   */
  preview: string;
  /**
   * Optional project title displayed as a `/ <Project>` breadcrumb next to the
   * `LORE` wordmark.
   */
  projectTitle?: string;
  /**
   * Optional semantic status pill displayed at the right edge of the header.
   */
  badge?: {
    tone: LoreEmailTone;
    label: string;
  };
  /**
   * Footer slot rendered outside the card (muted context line and links).
   */
  footer?: ReactNode;
  children: ReactNode;
}

/**
 * Shared monochrome zinc email shell for Lore transactional and notification
 * emails (#Q5403), rendered through `alepha/react/email`.
 *
 * Holds no localized copy of its own: every visible string arrives as a prop
 * or child so templates can pass EN/FR chrome without touching the container.
 *
 * Dark mode works by class: inline styles carry the light palette and a single
 * `<style>` block overrides `.lore-*` classes under
 * `@media (prefers-color-scheme: dark)` with `!important`.
 *
 * Known limit (accepted): Gmail's mobile apps ignore `prefers-color-scheme`
 * and force-invert colors without swapping images, so the black light-mode
 * logo can read poorly there; the `LORE` wordmark next to it stays legible.
 */
export const LoreEmailLayout = (props: LoreEmailLayoutProps) => {
  const lang = props.lang || "en";
  const baseUrl = props.baseUrl.trim().replace(/\/+$/, "");

  return (
    <Html lang={lang} dir={props.dir}>
      <Head>
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <meta name="color-scheme" content="light dark" />
        <meta name="supported-color-schemes" content="light dark" />
        <style dangerouslySetInnerHTML={{ __html: LORE_EMAIL_STYLESHEET }} />
      </Head>
      <Preview>{props.preview}</Preview>
      <Body
        className="lore-canvas"
        style={{
          margin: 0,
          padding: 0,
          backgroundColor: LORE_EMAIL_COLORS.light.canvas,
          color: LORE_EMAIL_COLORS.light.text,
          fontFamily: LORE_EMAIL_FONTS.sans,
          WebkitFontSmoothing: "antialiased",
        }}
      >
        <Container
          className="lore-outer"
          style={{
            maxWidth: "560px",
            width: "100%",
            margin: "0 auto",
            padding: "36px 16px",
          }}
        >
          <Section
            className="lore-card"
            style={{
              backgroundColor: LORE_EMAIL_COLORS.light.card,
              border: `1px solid ${LORE_EMAIL_COLORS.light.border}`,
              borderRadius: "12px",
              padding: "28px 32px",
            }}
          >
            <Row>
              <Column style={{ verticalAlign: "middle" }}>
                {baseUrl ? (
                  <>
                    <Img
                      src={`${baseUrl}/logo-512x512-light.png`}
                      alt=""
                      width={24}
                      height={24}
                      className="lore-logo-light"
                      style={{
                        display: "inline-block",
                        verticalAlign: "middle",
                        marginRight: "10px",
                        borderRadius: "4px",
                      }}
                    />
                    <Img
                      src={`${baseUrl}/logo-512x512.png`}
                      alt=""
                      width={24}
                      height={24}
                      className="lore-logo-dark"
                      style={
                        {
                          display: "none",
                          maxHeight: 0,
                          overflow: "hidden",
                          msoHide: "all",
                          verticalAlign: "middle",
                          marginRight: "10px",
                          borderRadius: "4px",
                        } as CSSProperties
                      }
                    />
                  </>
                ) : null}
                <span
                  className="lore-text"
                  style={{
                    fontFamily: LORE_EMAIL_FONTS.sans,
                    fontSize: "12px",
                    fontWeight: 700,
                    letterSpacing: "0.08em",
                    textTransform: "uppercase",
                    color: LORE_EMAIL_COLORS.light.text,
                    verticalAlign: "middle",
                  }}
                >
                  LORE
                </span>
                {props.projectTitle ? (
                  <>
                    <span
                      className="lore-muted"
                      style={{
                        color: LORE_EMAIL_COLORS.light.muted,
                        fontSize: "13px",
                        margin: "0 6px",
                        verticalAlign: "middle",
                      }}
                    >
                      /
                    </span>
                    <span
                      className="lore-muted"
                      style={{
                        color: LORE_EMAIL_COLORS.light.muted,
                        fontSize: "13px",
                        fontWeight: 500,
                        verticalAlign: "middle",
                      }}
                    >
                      {props.projectTitle}
                    </span>
                  </>
                ) : null}
              </Column>
              {props.badge ? (
                <Column
                  align="right"
                  style={{ verticalAlign: "middle", whiteSpace: "nowrap" }}
                >
                  <LoreEmailBadge
                    tone={props.badge.tone}
                    label={props.badge.label}
                  />
                </Column>
              ) : null}
            </Row>
            <Hr
              className="lore-hr"
              style={{
                border: "none",
                borderTop: `1px solid ${LORE_EMAIL_COLORS.light.border}`,
                margin: "18px 0 22px",
              }}
            />
            {props.children}
          </Section>
          {props.footer ? (
            <Section style={{ padding: "18px 4px 0" }}>{props.footer}</Section>
          ) : null}
        </Container>
      </Body>
    </Html>
  );
};
