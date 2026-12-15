# Alepha - Api Files

## Installation

Part of the `alepha` package. Import from `alepha/api/files`.

```bash
npm install alepha
```

## Overview

File storage with metadata: the `$storage` primitive plus the endpoints,
querying and retention that a database makes possible.

Declare a place to keep files with `$storage`. Every upload writes a `files`
row next to the blob, which is what powers paginated listing, TTL expiry,
tags, checksums and creator tracking.

```ts
class Media {
  avatars = $storage({ mimeTypes: ["image/png"], maxSize: 2 });
}

const stored = await this.avatars.upload(file, { user });
stored.id; // hand this to GET /api/files/:id
```

**Mounted routes**, under the API prefix (`/api` by default):

| Route                       | Guard               | Default policy                                   |
| --------------------------- | ------------------- | ------------------------------------------------ |
| `POST /api/files`           | `file:create`       | `default`, or a `clientUploads: true` `?bucket=` |
| `GET /api/files/:id`        | `file:read`         | `assertReadable`: uploader or admin only         |
| `GET /api/public/files/:id` | anonymous           | `assertPublic`: deny-all (404)                   |
| `GET /api/files`            | `admin:file:read`   | listing                                          |
| `GET /api/files/stats`      | `admin:file:read`   | statistics                                       |
| `PATCH /api/files/:id`      | `admin:file:update` | metadata                                         |
| `DELETE /api/files/:id`     | `admin:file:delete` | one file                                         |
| `POST /api/files/delete`    | `admin:file:delete` | several files                                    |

Both read routes are closed out of the box. Override `FileAccessProvider`
(`assertReadable`, `assertPublic`) to open a storage by its name.

**Features:**

- `$storage` primitive with MIME/size constraints and default TTL
- Upload/download HTTP endpoints, ETag-aware
- Paginated, filterable file queries
- TTL-based expiration swept by `system.files.purge-deleted`
- Storage statistics for the admin UI

Blobs _without_ a database are a `FileStorageProvider` concern - see
`alepha/bucket`.

## API Reference

### Primitives

- [`$storage`](/docs/reference-primitives-$storage) - Declares a named, constrained place to keep files.

### Providers

- [`DefaultStorage`](/docs/reference-providers-defaultstorage) - The `default` storage.
- [`FileAccessProvider`](/docs/reference-providers-fileaccessprovider) - Authorization policy for the two file read routes `AlephaApiFiles` mounts:
- [`StorageMultipartCapProvider`](/docs/reference-providers-storagemultipartcapprovider) - Lets the targeted `$storage` decide how many bytes a request may carry.

### Environment Variables

Environment variables used to configure this module. These can be set in your `.env` file or through your deployment configuration.

| Variable               | Type   | Default | Description                                                                                   |
| ---------------------- | ------ | ------- | --------------------------------------------------------------------------------------------- |
| `FILES_MAX_TOTAL_SIZE` | number | -       | Most megabytes all stored files may add up to, every storage together. 0 is unlimited.        |
| `FILES_MAX_USER_SIZE`  | number | -       | Most megabytes the uploads of one user may add up to, every storage together. 0 is unlimited. |
