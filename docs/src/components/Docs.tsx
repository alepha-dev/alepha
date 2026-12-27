import { PageOutline } from "@alepha/ui";
import { useMemo } from "react";

import type { DocProduct } from "../config/docs.ts";
import { outlineEntries } from "../helpers/outline.ts";
import BottomNavigation from "./doc/BottomNavigation.tsx";
import FileHeader from "./doc/FileHeader.tsx";
import HtmlContent from "./doc/HtmlContent.tsx";

interface ContentProps {
  product: DocProduct;
  slug: string;
  name: string;
  content: string;
  path?: string;
  readingTime?: number;
  lastModified?: string | null;
}

/**
 * One documentation page. Its `PageOutline` lists the headings the generator
 * marked, and scrolls to the `#hash` the page was opened on. Its entries are
 * read from the HTML too, so the rail is in the prerendered page rather than
 * appearing after hydration and narrowing the content under the reader.
 */
const Docs = (props: ContentProps) => {
  const entries = useMemo(() => outlineEntries(props.content), [props.content]);
  return (
    <PageOutline
      key={props.slug}
      title="On this page"
      entries={entries}
      className="docs-page"
      contentClassName="docs-page-main mx-auto flex flex-col gap-4 p-4 md:p-6"
    >
      {/* File Header */}
      <FileHeader
        name={props.name}
        path={props.path}
        readingTime={props.readingTime}
        lastModified={props.lastModified}
      />

      {/* Content */}
      <div
        style={{
          lineHeight: 1.8,
          fontSize: 14,
          color: "var(--color-text)",
        }}
      >
        <HtmlContent html={props.content} />
      </div>

      {/* Navigation */}
      <BottomNavigation product={props.product} slug={props.slug} />
    </PageOutline>
  );
};

export default Docs;
