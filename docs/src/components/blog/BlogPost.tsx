import { Alert, AlertDescription, Badge, PageOutline } from "@alepha/ui";
import {
  IconAlertTriangle,
  IconArrowLeft,
  IconArrowRight,
} from "@tabler/icons-react";
import { Link } from "alepha/react/router";
import { useEffect, useRef, useState } from "react";

import { useSiteCopy } from "../../i18n/useSiteCopy.ts";
import EcosystemFooter from "../layout/EcosystemFooter.tsx";
import { BlogBlockView, BlogCover } from "./BlogBlocks.tsx";
import {
  blogTitleSize,
  formatBlogDate,
  getBlogArticle,
  getBlogArticles,
} from "./blogData.ts";
import BlogPostBar from "./BlogPostBar.tsx";
import BlogTitleShare, { blogTitleOrigin } from "./BlogTitleShare.tsx";

export interface BlogPostProps {
  slug: string;
}

/**
 * Whether the element has scrolled under the site header (54px tall), which
 * is when the post's folded bar takes its place.
 */
const usePassedUnderHeader = () => {
  const ref = useRef<HTMLElement>(null);
  const [passed, setPassed] = useState(false);

  useEffect(() => {
    const target = ref.current;
    if (!target) {
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => setPassed(!entry.isIntersecting),
      { rootMargin: "-54px 0px 0px 0px" },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, []);

  return { ref, passed };
};

/** How much of the page is behind the reader, from 0 to 1. */
const useReadingProgress = () => {
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    let frame = 0;
    const read = () => {
      frame = 0;
      const span = document.documentElement.scrollHeight - window.innerHeight;
      setProgress(span > 0 ? Math.min(1, window.scrollY / span) : 0);
    };
    const onScroll = () => {
      if (!frame) {
        frame = requestAnimationFrame(read);
      }
    };
    read();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, []);

  return progress;
};

const BlogPost = (props: BlogPostProps) => {
  const { copy } = useSiteCopy();
  const labels = copy.blogPreview;
  const article = getBlogArticle(props.slug);
  const all = getBlogArticles();

  const progress = useReadingProgress();
  const head = usePassedUnderHeader();

  // So the list knows which title comes home when the reader goes back.
  useEffect(() => {
    blogTitleOrigin.arrive(props.slug);
  }, [props.slug]);

  const back = (
    <Link href="/blog" className="eco-post-back">
      <IconArrowLeft size={14} aria-hidden="true" />
      <span>{labels.title}</span>
    </Link>
  );

  if (!article) {
    return (
      <div className="terminal-page eco-page eco-blog-shell">
        <header className="eco-post-head">
          <div className="eco-blog-wrap">
            {back}
            <h1 className="eco-post-title is-headline">{labels.notFound}</h1>
          </div>
        </header>
        <EcosystemFooter />
      </div>
    );
  }

  // Newest first: the post before this one in time is the next in the list.
  const index = all.findIndex((item) => item.slug === article.slug);
  const previous = all[index + 1];
  const next = all[index - 1];

  return (
    <div className="terminal-page eco-page eco-blog-shell">
      <div
        className="eco-post-progress"
        style={{ transform: `scaleX(${progress})` }}
        aria-hidden="true"
      />

      <BlogPostBar
        article={article}
        visible={head.passed}
        backLabel={labels.title}
      />

      <article>
        <header ref={head.ref} className="eco-post-head">
          <div className="eco-blog-wrap">
            {back}
            <BlogTitleShare slug={article.slug} active>
              <h1
                className={`eco-post-title is-${blogTitleSize(article.title)}`}
              >
                {article.title}
              </h1>
            </BlogTitleShare>
            <p className="eco-post-subtitle">{article.subtitle}</p>
            <div className="eco-post-meta">
              <span className="eco-post-author">
                {article.author.avatar ? (
                  <img
                    src={article.author.avatar}
                    alt=""
                    width={28}
                    height={28}
                    className="eco-post-author-avatar"
                  />
                ) : (
                  <span className="eco-post-author-avatar" aria-hidden="true">
                    {article.author.initials}
                  </span>
                )}
                {article.author.name}
              </span>
              <Badge variant="outline">{article.tag}</Badge>
              <time dateTime={article.date}>
                {formatBlogDate(article.date)}
              </time>
              <span>{article.readTime}</span>
              {article.isSample ? (
                <Badge variant="tint" tone="warning">
                  {copy.pulse.sampleBadge}
                </Badge>
              ) : null}
            </div>
          </div>
        </header>

        <PageOutline
          title={labels.onThisPage}
          className="eco-blog-wrap eco-post-grid"
          contentClassName="eco-post-main"
        >
          {article.sampleNotice ? (
            <Alert>
              <IconAlertTriangle aria-hidden="true" />
              <AlertDescription>{article.sampleNotice}</AlertDescription>
            </Alert>
          ) : null}

          {article.cover ? (
            <BlogCover id={article.cover} caption={article.coverCaption} />
          ) : null}

          <div className="eco-article-body terminal-content">
            {article.blocks.map((block, blockIndex) => (
              <BlogBlockView key={blockIndex} block={block} />
            ))}
          </div>

          {previous || next ? (
            <nav className="eco-post-pager">
              {previous ? (
                <Link
                  href={`/blog/${previous.slug}`}
                  className="eco-post-pager-link"
                >
                  <span>
                    <IconArrowLeft size={13} aria-hidden="true" />
                    {labels.previous}
                  </span>
                  <strong>{previous.title}</strong>
                </Link>
              ) : (
                <span />
              )}
              {next ? (
                <Link
                  href={`/blog/${next.slug}`}
                  className="eco-post-pager-link is-next"
                >
                  <span>
                    {labels.next}
                    <IconArrowRight size={13} aria-hidden="true" />
                  </span>
                  <strong>{next.title}</strong>
                </Link>
              ) : null}
            </nav>
          ) : null}
        </PageOutline>
      </article>

      <EcosystemFooter />
    </div>
  );
};

export default BlogPost;
