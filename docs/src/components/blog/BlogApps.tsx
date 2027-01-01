import {
  IconArrowsSort,
  IconExternalLink,
  IconPlus,
  IconSearch,
} from "@tabler/icons-react";

interface AppRow {
  app: string;
  env: string;
  version: string;
  /** What the version column adds: releases behind, or a deploy running. */
  behind?: number;
  deploying?: boolean;
  address: string;
  uptime?: string;
  /** Days of the strip that were not fully up, counted from the left. */
  dips?: number[];
}

/** Invented copies: a showcase app, and one copy of the club app per club. */
const ROWS: AppRow[] = [
  {
    app: "platform",
    env: "production",
    version: "2.4.0",
    address: "example.app",
    uptime: "100%",
  },
  {
    app: "club",
    env: "acme-tennis",
    version: "1.8.2",
    address: "acme-tennis.example.app",
    uptime: "99.98%",
    dips: [6],
  },
  {
    app: "club",
    env: "demo-padel",
    version: "1.8.2",
    deploying: true,
    address: "demo-padel.example.app",
    uptime: "100%",
  },
  {
    app: "club",
    env: "north-judo",
    version: "1.8.1",
    behind: 1,
    address: "north-judo.example.app",
    uptime: "99.93%",
    dips: [3, 11],
  },
  {
    app: "club",
    env: "river-golf",
    version: "1.8.1",
    behind: 1,
    address: "golf.example.com",
    uptime: "100%",
  },
  {
    app: "club",
    env: "sunny-surf",
    version: "1.7.4",
    behind: 4,
    address: "sunny-surf.example.app",
    uptime: "100%",
  },
];

const DAYS = Array.from({ length: 16 }, (_, day) => day);

/** Lore's apps table, simplified: one row per deployed copy. */
export const BlogApps = (props: { caption: string }) => (
  <figure className="eco-blog-figure">
    <div className="eco-apps">
      <div className="eco-apps-bar" aria-hidden="true">
        <span className="eco-apps-search">
          <IconSearch size={14} stroke={1.8} />
          Search
        </span>
        <IconArrowsSort size={16} stroke={1.7} />
        <IconPlus size={16} stroke={1.7} />
      </div>
      <table>
        <thead>
          <tr>
            <th scope="col">App</th>
            <th scope="col">Env</th>
            <th scope="col">Version</th>
            <th scope="col" className="eco-apps-address">
              Address
            </th>
            <th scope="col" className="eco-apps-uptime">
              Uptime
            </th>
          </tr>
        </thead>
        <tbody>
          {ROWS.map((row) => (
            <tr key={row.env}>
              <td>
                <span
                  className={`eco-apps-dot${row.deploying ? " is-deploying" : ""}`}
                  aria-hidden="true"
                />
                {row.app}
              </td>
              <td>{row.env}</td>
              <td>
                <code>{row.version}</code>
                {row.deploying ? (
                  <span className="eco-apps-pill is-deploying">deploying</span>
                ) : row.behind ? (
                  <span className="eco-apps-pill">{row.behind} behind</span>
                ) : null}
              </td>
              <td className="eco-apps-address">
                {row.address}
                <IconExternalLink size={13} stroke={1.7} aria-hidden="true" />
              </td>
              <td className="eco-apps-uptime">
                <span className="eco-apps-strip" aria-hidden="true">
                  {DAYS.map((day) => (
                    <i
                      key={day}
                      className={row.dips?.includes(day) ? "is-dip" : undefined}
                    />
                  ))}
                </span>
                {row.uptime}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    <figcaption className="eco-blog-caption">{props.caption}</figcaption>
  </figure>
);
