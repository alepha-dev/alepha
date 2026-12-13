import { MarkdownView } from "@alepha/ui/markdown";

import AuthBrand from "../auth/AuthBrand.tsx";
import PageHeader from "../shared/header/PageHeader.tsx";
import LegalLinks from "./LegalLinks.tsx";

export interface LegalPageProps {
  /**
   * The page's Markdown, as the instance's admin wrote it in Admin >
   * Parameters. Never empty: an empty page is not found before it renders.
   */
  content: string;
}

/**
 * One of the instance's legal pages (#Q5022): the legal notice, the privacy
 * policy or the terms of use. The admin's Markdown in a narrow reading
 * column, the instance's brand above it, and the links to the other pages
 * under it.
 *
 * Plain `MarkdownView`, not `LoreViewer`: the text is the instance's, not a
 * project element, so there is no `[[…]]` reference to resolve.
 */
const LegalPage = (props: LegalPageProps) => {
  return (
    <>
      <PageHeader />
      {/*
        The layout clips its pages, so the page owns its scroll: a privacy
        policy runs to several screens.
      */}
      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-8 px-4 pt-20 pb-12">
          <AuthBrand />
          <MarkdownView content={props.content} />
          <LegalLinks className="justify-center border-t pt-6" />
        </div>
      </main>
    </>
  );
};

export default LegalPage;
