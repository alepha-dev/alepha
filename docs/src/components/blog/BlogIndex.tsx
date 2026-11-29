import {
  Badge,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  Segmented,
} from "@alepha/ui";
import { IconArrowRight, IconSearch } from "@tabler/icons-react";
import { Link } from "alepha/react/router";
import { useMemo, useState } from "react";

import { useSiteCopy } from "../../i18n/useSiteCopy.ts";
import EcosystemFooter from "../layout/EcosystemFooter.tsx";
import {
  type BlogArticle,
  blogTitleSize,
  formatBlogDate,
  getBlogArticles,
} from "./blogData.ts";

type BlogFilter = "all" | "article" | "release";

const BlogIndex = () => {
  const { copy } = useSiteCopy();
  const labels = copy.blogPreview;
  const articles = getBlogArticles();
  const [latest] = articles;
  const side = articles.filter(
    (post) => post.kind === "article" && post.slug !== latest?.slug,
  );

  const [filter, setFilter] = useState<BlogFilter>("all");
  const [query, setQuery] = useState("");

  const years = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const groups = new Map<string, BlogArticle[]>();
    for (const post of articles) {
      if (filter !== "all" && post.kind !== filter) {
        continue;
      }
      if (
        needle &&
        !`${post.title} ${post.excerpt} ${post.tag}`
          .toLowerCase()
          .includes(needle)
      ) {
        continue;
      }
      const year = post.date.slice(0, 4);
      groups.set(year, [...(groups.get(year) ?? []), post]);
    }
    return [...groups.entries()];
  }, [articles, filter, query]);

  const count = years.reduce((sum, [, posts]) => sum + posts.length, 0);
  const filters: Array<{ id: BlogFilter; label: string }> = [
    { id: "all", label: labels.everything },
    { id: "article", label: labels.articles },
    { id: "release", label: labels.releases },
  ];

  return (
    <div className="terminal-page eco-page eco-blog-shell">
      <section className="eco-blog-page">
        <div className="eco-blog-wrap">
          <h1 className="eco-blog-masthead">{labels.title}</h1>

          {latest ? (
            <div className={`eco-blog-top${side.length ? "" : " is-single"}`}>
              <Link href={`/blog/${latest.slug}`} className="eco-blog-latest">
                <div className="eco-blog-latest-meta">
                  <span className="eco-blog-latest-flag">{labels.latest}</span>
                  <time dateTime={latest.date}>
                    {formatBlogDate(latest.date)}
                  </time>
                  {latest.isSample ? (
                    <span className="eco-blog-latest-sample">
                      {copy.pulse.sampleBadge}
                    </span>
                  ) : null}
                </div>
                <h2
                  className={`eco-blog-latest-title is-${blogTitleSize(latest.title)}`}
                >
                  {latest.title}
                </h2>
                <p className="eco-blog-latest-excerpt">{latest.excerpt}</p>
                <div className="eco-blog-latest-foot">
                  <span className="eco-blog-latest-author">
                    {latest.author.avatar ? (
                      <img
                        src={latest.author.avatar}
                        alt=""
                        width={32}
                        height={32}
                      />
                    ) : null}
                    {latest.author.name} · {latest.readTime}
                  </span>
                  <IconArrowRight size={22} aria-hidden="true" />
                </div>
              </Link>

              {side.length ? (
                <div className="eco-blog-side">
                  <h2 className="eco-blog-side-label">{labels.articles}</h2>
                  <ul className="eco-blog-side-list">
                    {side.map((post) => (
                      <li key={post.slug}>
                        <Link
                          href={`/blog/${post.slug}`}
                          className="eco-blog-side-link"
                        >
                          <strong>{post.title}</strong>
                          <span>
                            {formatBlogDate(post.date)} · {post.readTime}
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="eco-blog-filters">
            <Segmented
              options={filters.map((item) => ({
                value: item.id,
                label: item.label,
              }))}
              value={filter}
              onChange={(value) => setFilter(value as BlogFilter)}
              variant="solid"
            />
            <InputGroup className="eco-blog-search">
              <InputGroupAddon>
                <IconSearch aria-hidden="true" />
              </InputGroupAddon>
              <InputGroupInput
                type="search"
                value={query}
                placeholder={labels.search}
                aria-label={labels.search}
                onChange={(event) => setQuery(event.currentTarget.value)}
              />
            </InputGroup>
            <span className="eco-blog-count">
              {count} {count === 1 ? labels.postOne : labels.postMany}
            </span>
          </div>

          {count === 0 ? (
            <p className="eco-blog-empty">{labels.empty}</p>
          ) : null}

          {years.map(([year, posts]) => (
            <div className="eco-blog-year" key={year}>
              <h2 className="eco-blog-year-label">{year}</h2>
              <ul className="eco-blog-rows">
                {posts.map((post) => (
                  <li key={post.slug}>
                    <Link href={`/blog/${post.slug}`} className="eco-blog-row">
                      <time className="eco-blog-row-date" dateTime={post.date}>
                        {formatBlogDate(post.date)}
                      </time>
                      <div className="eco-blog-row-main">
                        <div className="eco-blog-row-head">
                          <h3>{post.title}</h3>
                          {post.kind === "release" ? (
                            <Badge variant="outline">{labels.release}</Badge>
                          ) : null}
                          {post.isSample ? (
                            <Badge variant="tint" tone="warning">
                              {copy.pulse.sampleBadge}
                            </Badge>
                          ) : null}
                        </div>
                        <p>{post.excerpt}</p>
                        <span className="eco-blog-row-meta">
                          {post.tag} · {post.readTime}
                        </span>
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </section>

      <EcosystemFooter />
    </div>
  );
};

export default BlogIndex;
