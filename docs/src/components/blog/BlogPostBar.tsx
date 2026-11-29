import { IconArrowLeft } from "@tabler/icons-react";
import { Link } from "alepha/react/router";

import type { BlogArticle } from "./blogData.ts";

export interface BlogPostBarProps {
  article: BlogArticle;
  /** Shown once the post's own header has scrolled under the site header. */
  visible: boolean;
  backLabel: string;
}

/**
 * The post's header, folded into a bar under the site header while the
 * reader is in the text: back to the blog, the title and its subtitle, and
 * the author. Desktop only; it slides down from under the site header.
 */
const BlogPostBar = (props: BlogPostBarProps) => {
  const { article } = props;
  return (
    <div
      className={`eco-post-bar${props.visible ? " is-visible" : ""}`}
      aria-hidden={!props.visible}
      inert={!props.visible}
    >
      <div className="eco-post-bar-inner">
        <Link href="/blog" className="eco-post-bar-back">
          <IconArrowLeft size={14} aria-hidden="true" />
          <span>{props.backLabel}</span>
        </Link>
        <div className="eco-post-bar-title">
          <strong>{article.title}</strong>
          <span>{article.subtitle}</span>
        </div>
        <span className="eco-post-bar-author">
          {article.author.avatar ? (
            <img
              src={article.author.avatar}
              alt=""
              width={22}
              height={22}
              className="eco-post-author-avatar"
            />
          ) : null}
          {article.author.name}
        </span>
      </div>
    </div>
  );
};

export default BlogPostBar;
