import { Link } from "alepha/react/router";

import DocLink from "./DocLink.tsx";
import ShotTour from "./ShotTour.tsx";

const SHOTS = [
  {
    base: "/admin/users",
    label: "Users",
    caption:
      "Every account with its roles and status, searchable, filterable and paginated.",
  },
  {
    base: "/admin/user-detail",
    label: "User detail",
    caption:
      "Profile, security, sessions and that user's own audit trail, on four tabs.",
  },
  {
    base: "/admin/jobs",
    label: "Jobs",
    caption:
      "Every $job across every module: its schedule, last run, and success and error counts.",
  },
  {
    base: "/admin/parameters",
    label: "Parameters",
    caption:
      "Runtime configuration edited from the browser, versioned, with history and a factory reset.",
  },
  {
    base: "/admin/account",
    label: "Account",
    caption:
      "The self-service half: avatar, profile, password, sessions, API keys and connected apps.",
  },
  {
    base: "/admin/login",
    label: "Sign in",
    caption:
      "Sign-in, registration and password reset, generated from the realm settings.",
  },
];

const AdminSection = () => (
  <ShotTour
    id="admin"
    alt
    title="An admin panel you did not build"
    shots={SHOTS}
    label="Admin screens"
    altPrefix="Alepha admin panel"
  >
    <p className="admin-lead">
      <Link href="/docs/cli-commands-init#the-saas-preset">One flag</Link> on{" "}
      <code>init</code> and this is already there. Turn on a module and its
      screens appear on their own:{" "}
      <DocLink to="packages-alepha-api-users">users</DocLink>,{" "}
      <DocLink to="guides-security-authentication">sessions</DocLink>,{" "}
      <DocLink to="packages-alepha-api-keys">API keys</DocLink>,{" "}
      <DocLink to="packages-alepha-api-jobs">jobs</DocLink>,{" "}
      <DocLink to="packages-alepha-api-notifications">notifications</DocLink>,{" "}
      <DocLink to="packages-alepha-api-audits">audits</DocLink>,{" "}
      <DocLink to="packages-alepha-api-files">files</DocLink>,{" "}
      <DocLink to="packages-alepha-api-parameters">parameters</DocLink> and{" "}
      <DocLink to="packages-alepha-api-payments">payments</DocLink>.
    </p>
    <p className="admin-lead">
      Not a template you fork and then maintain, but modules that keep getting
      updates with the framework.
    </p>
  </ShotTour>
);

export default AdminSection;
