# useI18n

## Import

```typescript
import { useI18n } from "alepha/react/i18n";
```

## Overview

Hook to access the i18n service.

Without type arguments, `tr()` is typed against every dictionary registered
in `Dictionaries` (retaining `| (string & {})` for dynamic and
library keys). Passing `<Service, "en">` selects one dictionary explicitly.
