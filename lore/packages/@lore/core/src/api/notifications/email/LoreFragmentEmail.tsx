import type { LoreEmailRenderContext } from "./LoreEmail.ts";
import { LoreEmailLayout } from "./LoreEmailLayout.tsx";
import { LoreEmailMeta } from "./LoreEmailMeta.tsx";

export interface LoreFragmentEmailProps extends LoreEmailRenderContext {
  html: string;
  subject: string;
  lang?: string;
  dir?: "ltr" | "rtl";
  unsubscribeUrl?: string;
}

/**
 * Shell component used by `LoreEmailShellProvider` (#Q5410) to wrap
 * fragment-based notification emails (such as framework auth and security
 * templates) inside `LoreEmailLayout`.
 */
export const LoreFragmentEmail = (props: LoreFragmentEmailProps) => (
  <LoreEmailLayout
    lang={props.lang}
    dir={props.dir}
    baseUrl={props.baseUrl}
    preview={props.subject}
    footer={
      props.unsubscribeUrl ? (
        <LoreEmailMeta
          links={[{ label: "Unsubscribe", href: props.unsubscribeUrl }]}
        />
      ) : undefined
    }
  >
    <div
      className="lore-fragment"
      dangerouslySetInnerHTML={{ __html: props.html }}
    />
  </LoreEmailLayout>
);
