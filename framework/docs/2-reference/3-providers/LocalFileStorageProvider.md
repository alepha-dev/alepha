# LocalFileStorageProvider

## Import

```typescript
import { LocalFileStorageProvider } from "alepha/bucket";
```

## Overview

Filesystem-backed blob storage - the Node default when `S3_ENDPOINT` is
unset. Blobs live under `STORAGE_PATH`, else `<DATA_DIR>/buckets`
(`DataDirectory`), which must sit outside the deployed bundle so uploads
survive a redeploy.
