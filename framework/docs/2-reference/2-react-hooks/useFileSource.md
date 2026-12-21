# useFileSource

## Import

```typescript
import { useFileSource } from "alepha/react";
```

## Overview

What an `<img>`, a `<video>` or an `<audio>` takes as `src` for a file the
server keeps behind a session.

On the web it is the URL itself, from the first render. In a native shell
the file is loaded with the session's token first: `undefined` until then,
and the URL itself when it could not be, so the element fails as it would on
the web and its `onError` still runs.

## Examples

```tsx
const src = useFileSource(`/api/files/${props.fileId}`);
return <img src={src} alt={props.name} />;
```
