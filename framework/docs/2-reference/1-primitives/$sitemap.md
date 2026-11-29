# $sitemap

## Import

```typescript
import { $sitemap } from "alepha/react/sitemap";
```

## Overview

Expose a `sitemap.xml` generated from the application's `$page` primitives.

Registers a `GET /sitemap.xml` route that reads every registered page and
emits a standard XML sitemap. A page behind a guard (`use: [$secure()]`,
on the page or on a layout above it) is left out. Marked `static` by
default, so the build
prerenders it to `dist/public/sitemap.xml`. That file is what a built server
answers with too, because static files mount over the route, so its
`hostname` and `<lastmod>` are the build's. `alepha dev` answers live, and so
does a built server with `static: false`.

Without `lastmod`, every URL carries the date the sitemap was built, which
says nothing about any one page. With it, each URL carries the date its
content last changed, and a URL it has no date for carries none. `exclude`
leaves a URL out.

The hostname comes from `options.hostname`, falling back to `PUBLIC_URL`, then
to `""` (relative URLs). URLs that no page answers, a feed or an
`llms.txt`, are listed through `options.urls`.

## Options

| Option     | Type       | Required | Description                                                                                      |
| ---------- | ---------- | -------- | ------------------------------------------------------------------------------------------------ |
| `hostname` | `string`   | No       | Absolute base URL used to build `<loc>` entries (e.g                                             |
| `urls`     | `string[]` | No       | Extra URLs to list after the pages: files and routes that are not a `$page`, such as `/llms.txt` |
| `lastmod`  | `Object`   | No       | When the content at a URL last changed, as a W3C date (`2026-11-29`) or datetime                 |
| `exclude`  | `Object`   | No       | Leave a URL out of the sitemap                                                                   |
| `path`     | `string`   | No       | Route path the sitemap is served at.                                                             |
| `static`   | `boolean`  | No       | Prerender the sitemap to a static file at build time                                             |

## Examples

```ts
import { $sitemap } from "alepha/react/sitemap";

class AppRouter {
  sitemap = $sitemap();
}
```
