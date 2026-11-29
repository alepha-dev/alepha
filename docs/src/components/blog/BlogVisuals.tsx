import type { BlogBarRow } from "./blogData.ts";

export interface BlogChartProps {
  title: string;
  rows: BlogBarRow[];
  caption: string;
}

/**
 * Horizontal bars comparing a few named cases on one measure. Every bar
 * carries its value, and the case the article argues for takes the accent.
 */
export const BlogChart = (props: BlogChartProps) => {
  const { rows } = props;

  return (
    <figure className="eco-blog-figure">
      <div className="eco-blog-chart">
        <div className="eco-blog-chart-title">{props.title}</div>
        <div className="eco-blog-bars">
          {rows.map((row) => (
            <div key={row.label} className="eco-blog-bar-row">
              <div className="eco-blog-bar-meta">
                <span>{row.label}</span>
                <strong className={row.accent ? "is-accent" : ""}>
                  {row.display}
                </strong>
              </div>
              <div className="eco-blog-bar-track">
                <div
                  className={`eco-blog-bar-fill${row.accent ? " is-accent" : ""}`}
                  style={{ width: `${row.value}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      </div>
      <figcaption className="eco-blog-caption">{props.caption}</figcaption>
    </figure>
  );
};
