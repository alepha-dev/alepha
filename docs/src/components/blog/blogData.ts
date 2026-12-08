/** The picture at the top of an article: the suite stage. */
export type BlogCoverId = "suite";

export type BlogPipelineIcon =
  | "feedback"
  | "error"
  | "quest"
  | "epic"
  | "agent"
  | "pr"
  | "verify"
  | "deploy"
  | "edit"
  | "test"
  | "fix";

export interface BlogBarRow {
  label: string;
  /** Bar length, 0 to 100. */
  value: number;
  display: string;
  accent: boolean;
}

export interface BlogTerminalLine {
  kind: "cmd" | "out" | "ok" | "dim";
  text: string;
}

/**
 * One block of an article body. Text blocks take `code` spans in backticks
 * and `[label](href)` links. A `shot` names a screenshot under `public/`
 * without its `-light.png` or `-dark.png` suffix: both themes exist for every
 * one of them.
 */
export type BlogBlock =
  | { type: "p"; text: string }
  | { type: "h2"; text: string }
  | { type: "h3"; text: string }
  | { type: "list"; items: string[] }
  | { type: "quote"; text: string; by: string }
  /** An aside set apart from the text, under a label: "Note" when it names none. */
  | { type: "note"; label?: string; text: string }
  | { type: "stats"; items: Array<{ value: string; label: string }> }
  | { type: "code"; file: string; code: string }
  | {
      /** A picture under `public/`, the same in both themes. */
      type: "image";
      src: string;
      alt: string;
      /** A seedling growing out of the picture, where its stem meets the ground (960x600 pixels). */
      sprout?: { x: number; y: number };
      /** A small picture shown at its own size, centred, not across the column. */
      small?: boolean;
      /** The picture's real size, when it is not 960x600. */
      width?: number;
      height?: number;
      caption?: string;
    }
  | {
      type: "shot";
      base: string;
      alt: string;
      address: string;
      caption: string;
      width?: number;
      height?: number;
    }
  | {
      type: "terminal";
      title: string;
      lines: BlogTerminalLine[];
      caption: string;
    }
  | {
      type: "line";
      title: string;
      unit: string;
      labels: string[];
      values: number[];
      marker?: { index: number; label: string };
      caption: string;
    }
  | { type: "bars"; title: string; rows: BlogBarRow[]; caption: string }
  | {
      type: "pipeline";
      steps: Array<{
        icon: BlogPipelineIcon;
        label: string;
        detail: string;
        /** A step an agent job runs, drawn apart from the others. */
        job?: boolean;
        /** How many times the job runs before the chain moves on. */
        repeat?: number;
        /** A second source in the same column, below it, joining the line. */
        or?: { icon: BlogPipelineIcon; label: string; detail: string };
      }>;
      caption: string;
    }
  | { type: "star"; text: string; label: string; href: string }
  /** The agent loop as a pipe puzzle the reader closes by turning pipes. */
  | { type: "loop"; caption: string }
  /** A release's questline map, panned and zoomed in place. */
  | { type: "questmap"; caption: string }
  /** A rocket on its pad and a red button that launches it. */
  | { type: "launch" };

export type BlogKind = "release" | "article";

export interface BlogAuthor {
  name: string;
  initials: string;
  /** A square picture under `public/`, shown round. */
  avatar?: string;
}

export interface BlogArticle {
  slug: string;
  kind: BlogKind;
  isSample: boolean;
  date: string;
  readTime: string;
  tag: string;
  title: string;
  /**
   * The title search engines and shared links show, when the heading alone
   * says too little to be found: the heading stays `title`.
   */
  seoTitle?: string;
  subtitle: string;
  excerpt: string;
  author: BlogAuthor;
  sampleNotice?: string;
  /**
   * The picture a link to the post unfurls with, under `public/`, with its
   * real size: the site's own when the post names none.
   */
  social?: { src: string; width: number; height: number; alt: string };
  /** The picture at the top, when the post has one. */
  cover?: BlogCoverId;
  coverCaption?: string;
  blocks: BlogBlock[];
}

export const BLOG_SLUGS = ["v1", "agent-loop", "first"] as const;

export type BlogSlug = (typeof BLOG_SLUGS)[number];

const NICOLAS: BlogAuthor = {
  name: "Nicolas Foures",
  initials: "NF",
  avatar: "/blog/authors/nicolas-foures.jpg",
};

const first: BlogArticle = {
  slug: "first",
  kind: "article",
  isSample: false,
  date: "2026-11-29",
  readTime: "2 min",
  tag: "News",
  title: "First!",
  subtitle: "Alepha has a blog.",
  excerpt:
    "Technical posts about Alepha, and announcements of the next releases and new features.",
  author: NICOLAS,
  social: {
    src: "/blog/first/sunrise.webp",
    width: 960,
    height: 600,
    alt: "The sun rising over misty hills, a seedling growing on the nearest one",
  },
  blocks: [
    {
      type: "image",
      src: "/blog/first/sunrise.webp",
      alt: "The sun rising over misty hills, a seedling growing on the nearest one",
      sprout: { x: 480, y: 507 },
    },
    {
      type: "p",
      text: "Hello everyone! This is the place where you'll find posts on technical topics around Alepha, and announcements of the releases to come or of new features.",
    },
    { type: "h2", text: "A suite of tools" },
    {
      type: "p",
      text: "Alepha is a [TypeScript framework](/framework), a project management app ([Alepha Lore](/lore)) and a multitask HTTP server ([Alepha Bay](/bay)).",
    },
    {
      type: "p",
      text: "It's mainly built by one person, and it's heavily AI-assisted, not to say AI-generated now. There is no commercial goal behind the scenes; it's just a passion project, now used in production on real projects.",
    },
    { type: "h3", text: "A framework" },
    {
      type: "p",
      text: "The framework was born in 2023, before the AI invasion, to solve one problem: strictly standardizing [Node.js](https://nodejs.org) + [React](https://react.dev) + [Vite](https://vite.dev) code. It wasn't planned, but it turned out to be very useful later on: AI agents love uniform code, which slowly turned the framework into a gigantic boilerplate for vibe-coded projects (and I own that).",
    },
    {
      type: "p",
      text: "More about the framework and its features [here](/framework).",
    },
    { type: "h3", text: "Lore" },
    {
      type: "p",
      text: "To manage the framework's tasks, I did what most developers do: I built yet another to-do list app. It was perfect for dogfooding, and it pushed the [Cloudflare](https://www.cloudflare.com) integration a long way, since Alepha had only been used for [Docker](https://www.docker.com)/[k8s](https://kubernetes.io) production before. A year later, the little to-do list app has 626 `$action` and about 112 `$entity`.",
    },
    {
      type: "p",
      text: "Today it has become a massive tool, with full AI integration. It has even become a dev tool for non-coders, and more features are coming.",
    },
    {
      type: "p",
      text: "Lore's full description and screenshots are [here](/lore).",
    },
    { type: "h3", text: "Bay" },
    {
      type: "p",
      text: "The idea was to stop installing [nginx](https://nginx.org), [certbot](https://certbot.eff.org), backups and the rest on every VPS.",
    },
    {
      type: "p",
      text: "I used [Caddy](https://caddyserver.com)'s [CertMagic](https://github.com/caddyserver/certmagic) to build my HTTP server, added a deep integration so Lore can control it over WebSocket, and on top of that a launcher to run apps in the Alepha or [Docker](https://www.docker.com) format. Today it has also become a job launcher, to run prompts on a server.",
    },
    {
      type: "p",
      text: "More about Bay and how it works [here](/bay).",
    },
    { type: "h2", text: "What's next?" },
    {
      type: "p",
      text: "Releasing v1, for sure, which will freeze all of Alepha's APIs. Until then, releases bring framework bug fixes and new Lore features.",
    },
    {
      type: "star",
      text: "If you like the project, a star on GitHub helps a lot.",
      label: "Star on GitHub",
      href: "https://github.com/alepha-dev/alepha",
    },
  ],
};

const agentLoop: BlogArticle = {
  slug: "agent-loop",
  kind: "article",
  isSample: false,
  date: "2026-12-05",
  readTime: "8 min",
  tag: "Lore",
  title: "Agent Loop",
  seoTitle: "Agent Loop: self-healing apps with Claude Code",
  subtitle: "How I replaced myself.",
  excerpt:
    "From a ./task folder to a loop that turns feedback and errors into quests, pull requests and deploys on its own.",
  author: NICOLAS,
  social: {
    src: "/blog/agent-loop/questmap.webp",
    width: 1196,
    height: 630,
    alt: "A questline map: epics as boxes of quest cards, linked by what they depend on",
  },
  blocks: [
    {
      type: "loop",
      caption: "You probably won't read the post. This game is a summary.",
    },
    {
      type: "p",
      text: "With the [Alepha framework](/framework), the goal was to bring the tools an LLM needs to build its application without thinking too hard: **the libraries are already chosen**, the tooling is managed and versioned by the framework, and writing code is strict. It's handy, it works, but I wanted to push my research a bit further.",
    },
    { type: "h2", text: "A planning format" },
    {
      type: "p",
      text: "I've been a heavy Claude Code user since day one, and you quickly see the need to **log tasks and plan steps**. At first, you make your little `./task` folder, with markdown conventions in `AGENTS.md`, to rebuild a poor man's ticket system. Then you add the [superpowers](https://github.com/obra/superpowers) skill to get a frame: brainstorming, a plan as markdown, an implementation as markdown, then code, with reviews in the steps when needed.",
    },
    { type: "h3", text: "A history worth keeping" },
    {
      type: "p",
      text: "I was a bit anxious about committing `docs/superpowers` in projects: vibe coding was frowned upon when you're paid to code. So removing Claude's co-authored-by line and git-ignoring `docs/superpowers` was a must. But then you lost an interesting memory base: **a planning history that explained why** a given part of the system was built that way.",
    },
    {
      type: "p",
      text: "That's why I made [Lore](/lore): an excuse to test Alepha on Cloudflare and to play with the new MCP protocol, but mostly to **log the tasks to do in one place**. There were folios to store the markdown, and quests for the tasks to accomplish, with objectives. The quest format didn't fit big features, so very quickly I added quest chains. It's all based on World of Warcraft: your character is the project, and you do quests{!}, even quest chains, which live in zones (packages, business domains, ...). Quest chains were then renamed epics, so the tool would look like Jira.",
    },
    { type: "h3", text: "Epics and quests" },
    {
      type: "p",
      text: "And in fact, **the epic format turned out to be super handy**. You write a plan as an epic and its quests, you review it until the epic is 100% right (it takes the implementation decisions: 1, 2, 3, 20 if it must), and then you start the epic's implementation in another session. You can usually even use a cheaper model, since all the complexity has already been handled. I still use Opus to write the epic, for comfort, but Sonnet is very good too.",
    },
    {
      type: "p",
      text: "Long story short, I don't use superpowers anymore; I don't need it. **Lore's epics and quests give planning plus an optional memory**. Quests are linked to each other, and epics can be linked too. A tree draws itself, clear enough for robots and humans.",
    },
    {
      type: "questmap",
      caption:
        "A real release, 258 quests in 35 epics, with every title made generic.",
    },
    { type: "p", text: "The granularity is really nice:" },
    {
      type: "list",
      items: [
        "A release is N epics and N quests.",
        "An epic is N quests.",
        "A quest is N objectives.",
      ],
    },
    { type: "h2", text: "Beyond the dev server" },
    {
      type: "p",
      text: "Usually, when you want to polish your app, you start the dev server and tweak some parts surgically. Then you log that in one or more quests to feed the brain. It's cool, it's nice, but **it's tedious**. Starting your dev server, this dev mode: I find it old, a legacy of the pre-AI era. It's often necessary, but it shouldn't be the only option.",
    },
    { type: "h3", text: "One-shot apps" },
    {
      type: "p",
      text: "With my epics and quests format and Alepha, I was able to one-shot an app: I had a tree of 200 well-written quests, and **a robot could work quickly and efficiently for a few hours to build the app**: usable, functional, robust. The framework drastically cuts the technical choices to make, and Lore brings a path to follow and the list of business decisions.",
    },
    { type: "h3", text: "A feedback button, and errors too" },
    {
      type: "p",
      text: "It's cool, but the app is never perfect, and I don't have the knowledge to know what's missing. The person who asked for the app, on the other hand, knows very well: here I want this, here I want to see that like this, here I'd like such a thing, and so on. So the person explains it to me and I fall asleep. They have more legitimacy than I do on the app, and I don't understand their feature when they explain it. **So I add a {feedback}feedback button to the app**, and the person sends their feedback, with what they want and screenshots to illustrate it.",
    },
    {
      type: "p",
      text: "Then I have to turn that {feedback}feedback into a quest! Same for {error}crashes. [Sentry](https://sentry.io) is nice, I like the idea, but I just rebuilt Sentry for Alepha apps, with a format for robots. The idea is the same as feedback: an outside input, trusted or not, saying that something in the software must change. **A feedback becomes N quests, an error becomes N quests.**",
    },
    { type: "h3", text: "Clipboard engineer" },
    {
      type: "p",
      text: 'Starting the work on an epic, or a quest. Turning a feedback into a quest. At first I naively thought this had become my job. Then it became prompt templates, and I ended up adding a prompt manager to Lore. "Triage" was the official prompt to tell Claude, roughly: "look at the feedback and the errors, then make quests when you can". It had become ridiculous. **I was only there to copy ready-made prompts into the terminal** and check that the prompt didn\'t do anything stupid. In the end, the only thing I really checked was my Claude weekly quota. For the rest, I was lying to myself, saying my checks were useful.',
    },
    {
      type: "image",
      src: "/blog/agent-loop/ctrl-c.webp",
      alt: "A boy at a computer grins, types CTRL + C, then gives a thumbs up",
      small: true,
      width: 320,
      height: 240,
    },
    { type: "h3", text: "Accepting regressions" },
    {
      type: "p",
      text: "I quickly understood that **I had lost control**. I had become nobody: not an architect, not a project manager, nobody. Just a kind of janitor for a machine that churns out projects. So, of course, regressions started to appear. Not often, but they did, and honestly, had I looked, had I reviewed better, I could have avoided them. That's strong: it means my lack of attention, my loss of control, made the project lose time. But I also started to see that the more data Lore gathered on the project, the better the agents' decisions were: excellent decisions, ones even I wouldn't have thought of.",
    },
    {
      type: "p",
      text: "In fact, **the more data I added on the project, the more infallible the robots became**. I was giving Claude the timings, in milliseconds, of the Cloudflare Workers and D1 queries, and it was able to understand that one quest had caused a performance regression, that another quest had already tried to fix it, that we were about to enter a quest ping-pong, and that the solution was elsewhere.",
    },
    { type: "h2", text: "Full automation" },
    {
      type: "p",
      text: "It started with {feedback}feedback and {error}errors.",
    },
    {
      type: "p",
      text: "A concept of self-healing: when an {error}error is triggered, I wanted Claude to work on its own and do the quest if needed. **The system heals itself**; I don't want to deal with its nonsense.",
    },
    { type: "h3", text: "Agent host" },
    {
      type: "p",
      text: "So I looked at the famous `claude -p <prompt>`. I already had the prompt, Claude and a server. That's where [Alepha Bay](/bay) came in. At first, Bay was a kind of Lore agent to deploy apps, which I call a \"host\": a zero-Cloudflare alternative, with HTTPS based on Caddy and an S3 backup system to sleep soundly. A poor man's Cloudflare Workers and D1, without the replication.",
    },
    {
      type: "p",
      text: 'But everything was already there: a host, over WebSocket, running on a Linux machine. It only needed one more mode, an "agent" mode, saying that the machine (a VPS, whatever) can just run prompts with `claude -p` instead of managing apps. A kind of CI where you run prompt {agent}jobs. **Bay became an AI {agent}agent host**: it generates a temporary GitHub token to clone the source code, runs the prompt, waits for the result and cleans up.',
    },
    {
      type: "p",
      text: "And it's super cool. **New {error}error, {agent}Triage job, new quest!**",
    },
    { type: "h3", text: "Accepting your fate" },
    { type: "p", text: "What comes next is easy: automate everything." },
    {
      type: "pipeline",
      steps: [
        {
          icon: "error",
          label: "Error",
          detail: "in production",
          or: {
            icon: "feedback",
            label: "Feedback",
            detail: "sent from the app",
          },
        },
        { icon: "agent", label: "Triage", detail: "an agent job", job: true },
        { icon: "quest", label: "Quest", detail: "filed by the job" },
        { icon: "agent", label: "Work", detail: "an agent job", job: true },
        { icon: "pr", label: "Pull request", detail: "checked, merged" },
        { icon: "deploy", label: "Staging", detail: "deployed" },
      ],
      caption: "The same chain for an error and for a feedback.",
    },
    {
      type: "pipeline",
      steps: [
        { icon: "epic", label: "Create epic", detail: "written with you" },
        {
          icon: "agent",
          label: "Review epic",
          detail: "an agent job, × N",
          job: true,
          repeat: 3,
        },
        {
          icon: "agent",
          label: "Work on epic",
          detail: "an agent job",
          job: true,
        },
        { icon: "pr", label: "Pull request", detail: "checked, merged" },
        { icon: "deploy", label: "Staging", detail: "deployed" },
      ],
      caption:
        "An epic takes its own road: reviewed until it is right, then built in one job.",
    },
    {
      type: "p",
      text: "It's horrible, and it's beautiful too. Things happen that you don't know about. You can know: everything is logged, everything is accessible. But **your mental load is much easier to manage now**.",
    },
    {
      type: "p",
      text: "Then a bit of intelligence had to be added: a delay between a new {feedback}feedback and its {agent}Triage job, and a trusted or untrusted flag on feedback and triage, to avoid security holes. Security matters too: today the agent host stores zero Claude tokens and zero GitHub tokens. Compatibility as well, with GitHub Copilot as a second agent.",
    },
    {
      type: "p",
      text: "Long story short, **this is Alepha's final feature**. The cherry on the cake. Now it's time to release v1, and to polish the agent loop.",
    },
    {
      type: "star",
      text: "If you like the project, a star on GitHub helps a lot.",
      label: "Star on GitHub",
      href: "https://github.com/alepha-dev/alepha",
    },
  ],
};

const v1: BlogArticle = {
  slug: "v1",
  kind: "release",
  isSample: false,
  date: "2026-12-07",
  readTime: "5 min",
  tag: "Release",
  title: "1.0",
  seoTitle: "Alepha 1.0: launch day",
  subtitle: "Launch day",
  excerpt:
    "Alepha 1.0 is out, after two years and 10,000 commits: what the freeze means, what Alepha stands on, and what comes next.",
  author: NICOLAS,
  blocks: [
    { type: "launch" },
    { type: "h2", text: "1.0.0!!!" },
    {
      type: "p",
      text: "In practice, it means that from now on **the framework will have no breaking changes** (or few). Either way, everything will be documented properly. For a long time I truly meant to go for zero breaking changes, but I came to realize that with AIs, you can break small things and the migration goes easily. That's no reason to break everything, though: the goal now is to freeze the whole framework.",
    },
    {
      type: "p",
      text: "It's also **a feature freeze for Lore**. Today it's a big baby, and I'd like to take the time to finish and polish some features.",
    },
    {
      type: "note",
      text: "To me, a really important part of Lore is [Deploy](/lore/docs/ship-deploying): a tool to manage Cloudflare apps properly. Today it isn't put forward at all, and that's a shame.",
    },
    { type: "h2", text: "Where things stand" },
    {
      type: "p",
      text: "A short list of what's behind Alepha. Who, what, why. Alepha is a HUGE rewrite of many TypeScript libraries, but there is still solid ground under it, and **it builds on a few ecosystems I think highly of**.",
    },
    { type: "h3", text: "Cloudflare" },
    {
      type: "p",
      text: "This one is the good news along the way. I discovered [Cloudflare Workers](/docs/guides-deployment-cloudflare) a little after creating the Alepha framework, and I really liked the pseudo serverless concept: very strict constraints, and at the end an app that is truly fast and cheap. It became the priority: **Alepha should not only build to a Docker image, it also had to run on Cloudflare**.",
    },
    {
      type: "p",
      text: "Today there is **one universal interface** for [the database](/docs/guides-persistence-repository), [the cache](/docs/guides-persistence-caching), [queues and crons](/docs/guides-features-background-jobs), [file storage](/docs/guides-persistence-storage), [websockets](/docs/guides-realtime-websocket), [AI](/docs/guides-ai-assistant), and more! [Lore](/lore) is built on it: the app has 500 web services and 100 pages, and it runs perfectly in one poor Worker and perfectly in a Docker container. It's beautiful.",
    },
    {
      type: "note",
      label: "Technical moment",
      text: "When you build an Alepha app, we boot it without starting it, and collect the list of its primitives, crons, and so on. So if you compile for Cloudflare, we pick up your app's crons and generate a `wrangler.jsonc` tailored to the app. The same principle would work for Vercel, if Vercel support comes back one day (it existed at the very beginning!).",
    },
    {
      type: "p",
      text: "Anyway, I'll probably write a post on Alepha and Cloudflare, because I'm a big fan of the result and I've spent **hundreds of hours optimizing Alepha so it fits easy peasy in a Worker**.",
    },
    { type: "h3", text: "The libraries behind Alepha" },
    {
      type: "p",
      text: "React, Drizzle, Vite: **these are the big pillars**. Since the beginning! There are also about ten npm packages behind them, mostly for security, websockets, or drivers.",
    },
    {
      type: "p",
      text: "Drizzle was the foundation of [AlephaORM](/docs/packages-alepha-orm-core). I wanted to offer an experience like TypeORM, but based on Drizzle, with [SQLite and Postgres](/docs/guides-persistence-sqlite-or-postgres) supported today. For my projects, **one codebase for two providers** matters. I get the idea that it's \"better\" to go all-in on one database, but it's silly to lock yourself in a bubble when 95% of the code is shared. Lore is a good example: it's SQLite first, because it was born to run on D1 (so zero transactions T_T), but Postgres compatibility is OK.",
    },
    {
      type: "p",
      text: "[React](/docs/guides-frontend-react), I was born with it. I never understood why they won't bundle the types in the package, I never understood why they killed class components, I never understood the ROI of RSC, but that's OK! I like JSX/TSX, and it's clearly one of the most popular front-end libraries. **Alepha doesn't support RSC, and it isn't planned for now.**",
    },
    {
      type: "p",
      text: "Vite is the third big library in Alepha. It isn't runtime, it's mostly for building, and it works well. I started with a plugin architecture: you add the \"alepha vite plugin\" and off you go, `vite build`! But in the end it wasn't viable: today it's `alepha build` that **runs Vite for you** (twice, even). It's also a good way to prepare for a future where Vite is replaced by Bun.",
    },
    { type: "h3", text: "Bun" },
    {
      type: "p",
      text: "I love Bun. But I almost never use it. By default the Alepha ecosystem is based on Node.js, and Bun is an option. **I'm too scared to go all-in on Bun.** And yet it would feel so good. The Bun ecosystem could handle:",
    },
    {
      type: "list",
      items: [
        "the build: no more Vite!",
        "lint and format: no more oxc!",
        "Postgres, Redis, websockets: no more libraries! Alepha would be very, very light.",
      ],
    },
    {
      type: "p",
      text: "But today, **it's better to be compatible with Node AND Bun**. Even if some niche features, like `alepha compile` or `@alepha/desktop`, are Bun only.",
    },
    {
      type: "note",
      text: "I tried to add Deno along the way, but it was dropped.",
    },
    { type: "h2", text: "What's next?" },
    { type: "p", text: "Same as before v1: I don't know!" },
    {
      type: "p",
      text: "Today, Alepha doesn't exist outside my universe. It runs in production, on plenty of apps, one of them pretty big. Friends play with it, some for a while now, and everyone is happy. But overall, **it stays in a very French bubble**. I think that if you, reading these lines, don't know the author personally, then Alepha has stepped up. And if on top of that you don't speak French, well, that's the miracle. \\o/",
    },
    { type: "h3", text: "The master boilerplate" },
    {
      type: "p",
      text: "Alepha's goal is still to be a kind of boilerplate framework. With the `vendor()` concept, the idea is that **the framework is committed in your repository**: you can edit its code if things really go south, and robots don't need to know the framework, because the framework is your code. Behind that, there will be regular updates of React and friends, and features that follow the times (a bit more AI?).",
    },
    {
      type: "p",
      text: "I also know that some modules, like `alepha/mcp`, move a lot, because the spec moves a lot. As I write these lines, **there is still no clean way to upload a file** without going through base64 in a JSON.",
    },
    { type: "h3", text: "More apps like Lore" },
    {
      type: "p",
      text: "I plan to build an IdP app, a kind of minimalist Keycloak that runs on Cloudflare. Honestly, [all the modules](/docs/guides-security-authentication) are ready; it's just the pretension of making a mini Keycloak that bothers me, and it will take time to make it serious and credible. But it's a real need: **I want an app for SSO that runs on Cloudflare**.",
    },
    {
      type: "p",
      text: "Before that, there is work on `@alepha/commerce`: the aim is to produce an e-commerce site that is complete, rich and professional. I don't know where it's going yet, but it's on the Alepha roadmap and people are waiting for the famous \"Alepha Shop\", so **it's one of the priorities**.",
    },
    {
      type: "p",
      text: "A lot of work went into `@alepha/capacitor`, and it isn't finished. Basically it's just a way to put your site (as an SPA) in an Android or iOS app, nothing sexy. But **Alepha brings a huge ecosystem with it**, like [OTA](/docs/packages-alepha-capacitor-ota) to update your code live in production, and soon the whole suite to [track errors and performance](/lore/docs/ship-telemetry) in Lore!",
    },
    { type: "h2", text: "Thank you, thank you" },
    {
      type: "p",
      text: "To all the friends who played with Alepha, yesterday, today and tomorrow! Adoption came mostly through Lore, which wasn't planned, but never mind: **it's a joy to make things and see they can help others**.",
    },
    {
      type: "p",
      text: "Alepha is now max level, but a new game mode begins.",
    },
    {
      type: "star",
      text: "If you like the project, a star on GitHub helps a lot.",
      label: "Star on GitHub",
      href: "https://github.com/alepha-dev/alepha",
    },
  ],
};

const ARTICLES: BlogArticle[] = [v1, agentLoop, first];

/** Every post, newest first. */
export const getBlogArticles = (): BlogArticle[] => ARTICLES;

export const getBlogArticle = (slug: string): BlogArticle | undefined =>
  ARTICLES.find((article) => article.slug === slug);

/** An article's date as a reader sees it, the same on the server and in the browser. */
export const formatBlogDate = (date: string): string =>
  new Intl.DateTimeFormat("en-US", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00Z`));

/** The anchor of a section heading, from its text. */
export const blogHeadingId = (text: string): string =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

/** A short title is set as a poster, a long one as a headline. */
export const blogTitleSize = (title: string): "poster" | "headline" =>
  title.length <= 16 ? "poster" : "headline";
