# useMcpApp

## Import

```typescript
import { useMcpApp } from "alepha/mcp/view";
```

## Overview

The MCP Apps call this view shows: the tool's input and result as the host
sends them, its theme, and the requests a view may make back.

```tsx
const SalesChart = () => {
  const app = useMcpApp();
  const sales = app.result?.structuredContent as { total: number } | undefined;
  return (
    <button onClick={() => app.callTool("refresh_sales")}>
      {sales?.total ?? "Loading"}
    </button>
  );
};
export default SalesChart;
```

`input` holds the complete arguments only. While the model is still writing
them, a host may send them as `partialInput`, to preview and not to act on.

`openLink` and `sendMessage` resolve to `false` when the host refused, for
instance because the person declined its confirmation:

```tsx
if (!(await app.sendMessage("Compare with last year"))) {
  setNotice("The message was not sent.");
}
```

Only inside a view mounted by `McpView.mount`, which `alepha build` and
`alepha dev` do for a `$tool({ ui: { view } })`, or under an explicit
`bridge`.
