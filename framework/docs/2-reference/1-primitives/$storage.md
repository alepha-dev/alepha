# $storage

## Import

```typescript
import { $storage } from "alepha/api/files";
```

## Overview

Declares a named, constrained place to keep files.

A storage is a logical partition - a prefix inside one cloud bucket, or one
directory on disk. It is **not** a cloud bucket per storage: `S3` and `R2`
key objects as `{prefix}/{storage}/{fileId}`, the prefix being
`S3_KEY_PREFIX`, else `alepha.name`; the local filesystem as
`{storage}/{fileId}` under its own directory.

Every upload writes a row to the `files` table alongside the blob, which is
what makes `StoragePrimitive.list` a real paginated query, and what
makes `ttl`, `tags` and creator tracking work at all. That is why `$storage`
lives in `alepha/api/files` and needs an ORM connection.

**Routes it mounts.** Declaring a `$storage` brings in `AlephaApiFiles`,
which mounts, under the API prefix (`/api` by default):

- `POST /api/files` (`file:create`): uploads to `default`, or to the storage
  `?bucket=` names when it sets `clientUploads: true` (403 otherwise).
- `GET /api/files/:id` (`file:read`): then
  `FileAccessProvider.assertReadable`, by default the uploader or an admin
  only. `Cache-Control: private`.
- `GET /api/public/files/:id` (anonymous): `FileAccessProvider.assertPublic`,
  by default deny-all (404). `Cache-Control: public`, a week.
- `GET /api/files`, `GET /api/files/stats` (`admin:file:read`),
  `PATCH /api/files/:id` (`admin:file:update`), `DELETE /api/files/:id` and
  `POST /api/files/delete` (`admin:file:delete`).

Both read routes are closed by default. To open a storage, substitute a
subclass of `FileAccessProvider` that lets its `bucket` through in
`assertReadable` and/or `assertPublic`.

**Need blobs without a database?** Inject `FileStorageProvider` from
`alepha/bucket` directly. You get `upload`/`download`/`delete`/`list`
against S3, R2 or disk, and you give up metadata, expiry, querying and the
HTTP endpoints.

## Options

| Option          | Type                                       | Required | Description                                                                        |
| --------------- | ------------------------------------------ | -------- | ---------------------------------------------------------------------------------- |
| `name`          | `string`                                   | No       | Unique name for this storage                                                       |
| `description`   | `string`                                   | No       | Human-readable purpose, surfaced by the inspector and the admin UI.                |
| `mimeTypes`     | `string[]`                                 | No       | Allowed MIME types                                                                 |
| `maxSize`       | `number`                                   | No       | Maximum file size in **megabytes**                                                 |
| `ttl`           | `DurationLike`                             | No       | Default lifetime for files placed here                                             |
| `clientUploads` | `boolean`                                  | No       | Let a client name this storage in `POST /files?bucket=`                            |
| `userQuota`     | `boolean`                                  | No       | Count this storage's files in their uploader's share of `filesOptions.maxUserSize` |
| `provider`      | `Service<FileStorageProvider> \| "memory"` | No       | Storage backend                                                                    |

## Examples

```ts
class Media {
  avatars = $storage({
    mimeTypes: ["image/jpeg", "image/png", "image/webp"],
    maxSize: 2,
  });

  // Temporary uploads clean themselves up.
  scratch = $storage({ ttl: [1, "day"], maxSize: 50 });

  async setAvatar(file: FileLike, user: UserAccountToken) {
    const stored = await this.avatars.upload(file, { user });
    return stored.id;
  }
}
```
