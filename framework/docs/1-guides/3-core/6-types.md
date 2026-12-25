# Types

Alepha provides schema validation through the `z` singleton from `"alepha"`. It wraps [Zod 4](https://zod.dev) with opinionated defaults: `z.text()` strings carry length limits and trimming, format types are tagged for the ORM and OpenAPI, and objects strip unknown keys.

Import `z` from `alepha`, not from `zod` - a schema built with the raw library carries none of those defaults.

## Basic Usage

```typescript check
import { z } from "alepha";

const userSchema = z.object({
  id: z.uuid(),
  email: z.email(),
  name: z.text(),
  age: z.integer().optional(),
});
```

`z` returns Zod schemas, so anything that accepts a Zod type accepts them. They are built on `zod/mini` with the common chained methods added back: `.parse()`, `.safeParse()`, `.optional()`, `.nullable()`, `.default()`, `.min()`, `.max()`, `.refine()`, `.transform()`, `.extend()`, `.pick()`, `.omit()` and `.partial()` all work as usual (see [Accessing Zod Directly](#accessing-zod-directly) for what does not).

`z` carries values only, so `z.infer<typeof schema>` does not resolve. Extract a schema's type with `Infer` instead:

```typescript
import type { Infer } from "alepha";

type User = Infer<typeof userSchema>;
```

## Strings

### z.string() vs z.text()

`z.string()` creates a raw string with no length limit. Use it for internal values where length is irrelevant.

`z.text()` adds length limits and text processing. Use it for user input, database fields, and API schemas.

```typescript
z.string(); // no limits
z.text(); // max 255 chars, trimmed
z.text({ size: "short" }); // max 64 chars, trimmed
z.text({ size: "long" }); // max 1024 chars, trimmed
z.text({ size: "rich" }); // max 65535 chars, trimmed
```

`z.text()` trims whitespace by default. You can control this and enable lowercase conversion:

```typescript
z.text({ trim: false }); // no trimming
z.text({ trim: true, lowercase: true }); // trim + lowercase
```

### Text Presets

Shorthand methods for common text sizes:

```typescript
z.shortText(); // same as z.text({ size: "short" })  - 64 chars
z.longText(); // same as z.text({ size: "long" })   - 1024 chars
z.richText(); // same as z.text({ size: "rich" })   - 65535 chars
```

### Length Limits

The size presets cap at 64 (`short`), 255 (`regular`), 1024 (`long`), and 65535 (`rich`) characters. An explicit `maxLength` overrides the preset cap:

```typescript
z.text({ maxLength: 1_000_000 }); // overrides the 255 default
```

## Numbers

```typescript
z.number(); // any number
z.integer(); // integer (no fractional part)
z.int32(); // integer clamped to signed 32-bit range (-2147483648 to 2147483647)
z.int64(); // JS-safe integer (-9007199254740991 to 9007199254740991)
```

`z.int64()` is NOT a true 64-bit integer. JavaScript cannot represent all int64 values. For true int64, use `z.bigint()` which stores values as strings.

Chain zod's native number checks for bounds:

```typescript
z.integer().min(0).max(100);
z.number().gt(0);
```

## Objects

Objects silently strip unknown keys (standard Zod behavior):

```typescript
const schema = z.object({
  name: z.text(),
  email: z.email(),
});
// { name: "alice", email: "a@b.c", extra: true } → { name: "alice", email: "a@b.c" }
```

Use zod's `.strict()` if you want extra keys to be rejected instead.

## Arrays

Arrays are unbounded by default. Add explicit bounds where the input is untrusted:

```typescript
z.array(z.string()); // no cap
z.array(z.string()).max(50); // max 50 items
z.array(z.string()).min(1); // at least 1 item
```

## Modifiers

### Optional and Nullable

```typescript
z.string().optional(); // string | undefined
z.string().nullable(); // string | null
```

These can be combined:

```typescript
z.string().nullable().optional(); // string | null | undefined
```

### Partial, Pick, Omit

```typescript
const user = z.object({
  id: z.uuid(),
  name: z.text(),
  email: z.email(),
});

user.partial(); // all fields optional
user.pick({ id: true, name: true }); // only id and name
user.omit({ id: true }); // name and email only
```

### Extend

Add properties to an existing schema:

```typescript
const baseUser = z.object({
  id: z.uuid(),
  name: z.text(),
});

const admin = baseUser.extend({
  role: z.literal("admin"),
  permissions: z.array(z.text()),
});
```

To merge multiple base schemas, spread their `.shape` into a new object:

```typescript
z.object({ ...baseUser.shape, ...timestamped.shape, extra: z.text() });
```

## Format Types

### Bigint

String-encoded arbitrary-precision integer:

```typescript
z.bigint(); // validates "123456789", "-42", etc.
```

Values are represented as strings to avoid JavaScript number limitations.

### UUID

```typescript
z.uuid(); // validates UUID format (e.g. "550e8400-e29b-41d4-a716-446655440000")
```

### URL

```typescript
z.url(); // validates URL format
```

### File and Stream

```typescript
z.file(); // file-like object (browser File API compatible)
z.file({ maxBytes: 1_048_576 }); // caps what the multipart parser accepts for this route
z.stream(); // experimental streaming type
z.stream({ maxBytes: 1_048_576 }); // same cap, applied to the streamed part
```

`maxBytes` is runtime-enforced - the multipart parser reads it and refuses larger uploads
with a 413. Careful with the neighbouring `$storage({ maxSize })`, which is declared in
**megabytes**; mixing the two units up is silent in both directions.

## Domain Types

### Email

```typescript
z.email(); // validates email format (no trimming or lowercasing - whitespace is rejected)
```

### Phone (E.164)

```typescript
z.e164(); // validates E.164 format, e.g. "+1234567890"
```

### Language Tag (BCP 47)

```typescript
z.bcp47(); // a language, or a language and a two-letter region, e.g. "en", "en-US", "fr-CA"
```

Not every BCP 47 tag: script and numeric-region subtags (`zh-Hant`, `es-419`) are refused, and so is any other casing (`en-us`).

### Date and Time

```typescript
z.datetime(); // ISO 8601 date-time, e.g. "2026-01-15T10:30:00Z"
z.date(); // ISO 8601 date, e.g. "2026-01-15"
z.time(); // ISO 8601 time, e.g. "10:30:00"
z.duration(); // string tagged with the ISO 8601 duration format (not runtime-validated)
z.dateRange(); // a closed pair of days, e.g. ["2026-01-01", "2026-01-31"]
```

### Date ranges

`z.dateRange()` is one field for a window of calendar days, and **both ends
are mandatory**. That is the decision the rest follows from: it removes open
bounds, which is the only thing an array could not express, so `.optional()`
is the single way to say "no range" and `["2026-01-01", ""]` is never a state.
The end may equal the start; a one-day range is a range.

```typescript
const filters = z.object({
  createdAt: z.dateRange().optional(),
});
```

It emits `{ type: "array", items: { type: "string", format: "date" },
minItems: 2, maxItems: 2, format: "date-range" }`. The `format` tag sits on
the **array**, not only on its items, because nothing else can tell a range
from an ordinary list of two dates - and that is what makes a `Control` bound
to the field render a range picker rather than a multi-select.

Across a query string it round-trips both ways: `?createdAt=2026-01-01,2026-01-31`
from a hand-written URL, and the JSON form the framework's own HTTP client
produces for any object-valued query param.

Resolving a day to an instant is the **caller's** job, and UTC is the answer
to reach for:

```typescript
const from = `${range[0]}T00:00:00.000Z`;
const to = `${range[1]}T23:59:59.999Z`;
```

A reader filtering "8 Sep" arguably means their local 8 Sep, but the server is
not told their offset, and UTC is what makes a shared link select the same
rows for everyone.

## Enums

String enums with built-in validation:

```typescript
z.enum(["ACTIVE", "INACTIVE", "BANNED"]);
// validates that the value is one of the listed strings
```

## Other Types

```typescript
z.literal("value")    // literal value
z.boolean()         // boolean
z.null()            // null
z.any()             // any (no validation)
z.void()            // void
z.undefined()       // undefined
z.union([...])      // union of schemas
z.tuple([...])      // fixed-length array
z.record(k, v)      // Record<K, V>
z.json()            // Record<string, any> - convenience for JSON blobs
```

## Helpers

```typescript
z.coerce.number(); // zod's coercion namespace, for string boundaries (query, headers, env)
z.constantCase(); // text matching ^[A-Z_-]+$, e.g. "ORDER_PAID"
z.binary(); // string tagged with the "binary" format
z.valueLabel(); // { value: constantCase, label: text, description?: longText }
z.page(itemSchema); // the pagination envelope: { content: T[], page: { number, size, ... } }
z.toJSONSchema(schema); // JSON Schema export, with Alepha's internal metadata stripped
z.custom<MyType>(); // a typed passthrough: carries a type, validates nothing
```

`z.custom<T>()` is for a value whose shape is already owned and checked elsewhere (an `$atom` over a type an API client produces). Never use it for anything crossing a trust boundary: a request body, a query parameter or an env var declared this way is unvalidated input that reads as if something checked it.

## Validation

Alepha validates data through `alepha.codec.validate()`. This is the same validation used internally by `$action`, `$env`, and other primitives.

```typescript check
import { Alepha, z } from "alepha";

const alepha = Alepha.create();
const schema = z.object({
  name: z.text(),
  email: z.email(),
});

const result = alepha.codec.validate(schema, {
  name: "  Alice  ",
  email: "alice@example.com",
});
// result: { name: "Alice", email: "alice@example.com" }
```

Validation is a thin wrapper over `schema.safeParse` - everything beyond type checking lives **in the schema itself**:

- **Trimming**: strings created with `z.text()` are trimmed by default (`trim: false` opts out).
- **Lowercase**: strings created with `z.text({ lowercase: true })` are lowercased.
- **Unknown keys**: objects strip keys not declared in the schema.
- **Defaults**: `.default(...)` values are applied.

There is no extra coercion layer: `null` in a non-nullable field is a validation error, and a non-array value passed to an array schema is rejected, not wrapped.

If validation fails, a `SchemaValidationError` is thrown with details about the first failing constraint: its message reads `Invalid input: <reason> at <path>` (for a missing field, the reason is `'<path>' is required`), and `error.data` carries `{ message, path, issues, params }`, with `path` as a JSON pointer such as `/address/city` and `params` the raw Zod issue. A failure at the root has an empty `path`, and the message then drops the ` at <path>` part. `issues` lists every failing field as `{ path, message }` (at most 50), so a form can show every bad field after one submit; `message` and `path` are the first of them.

## Encoding

`alepha.codec.encode()` validates data and serializes it to a target format:

```typescript
const schema = z.object({
  id: z.uuid(),
  name: z.text(),
});

// Validate and return the cleaned object (default)
const obj = alepha.codec.encode(schema, data);

// Validate and serialize to JSON string
const json = alepha.codec.encode(schema, data, { as: "string" });

// Validate and serialize to binary (for protobuf, msgpack, etc.)
const bytes = alepha.codec.encode(schema, data, { as: "binary" });
```

You can skip validation with `validation: false`:

```typescript
alepha.codec.encode(schema, data, { validation: false, as: "string" });
```

### Codec Formats

The default codec is `"json"`. Additional codecs like Protobuf can be registered:

```typescript
alepha.codec.register({
  name: "protobuf",
  codec: myProtobufCodec,
});

alepha.codec.encode(schema, data, { encoder: "protobuf", as: "binary" });
```

## Decoding

`alepha.codec.decode()` deserializes data and validates it against a schema:

```typescript
const result = alepha.codec.decode(schema, jsonString);
// result is validated and typed as Infer<typeof schema>
```

Specify a codec if the data isn't standard JSON:

```typescript
const result = alepha.codec.decode(schema, binaryData, { encoder: "protobuf" });
```

Validation runs automatically after decoding. Disable it with `validation: false`.

## Schema Introspection

Code that walks a schema (a form builder, a table generator) reads it through `z.schema.*` rather than Zod internals:

```typescript check
import { z } from "alepha";

const order = z.object({
  status: z.enum(["OPEN", "PAID"]),
  note: z.text().optional(),
  currency: z.text().default("EUR"),
});

z.schema.requiredInputKeys(order); // ["status"]: optional and defaulted keys are not required
z.schema.enumOptions(order.shape.status); // ["OPEN", "PAID"]
z.schema.defaultValue(order.shape.currency); // "EUR"
```

`requiredInputKeys` answers what an input must carry, not whether a column may be `NULL`: a `.nullable()` key stays required, because `null` is a value and the key still has to carry it, while a defaulted key is not required although its column is `NOT NULL`.

`z.schema` also has type guards (`isObject`, `isArray`, `isEnum`, `isDateTime`, ...), `unwrap` to peel optional, nullable and default wrappers, and `meta` to read what a schema was tagged with.

## Accessing Zod Directly

Schemas built by `z` are Zod schemas, so for anything `z` does not wrap, the
common chained methods work on them directly:

```typescript
schemaA.and(schemaB);
```

Only a curated part of classic Zod's chain exists, though. Classic-only methods
such as `.email()`, `.uuid()`, `.url()`, `.strip()`, `.isOptional()`,
`.removeDefault()` or `.toJSONSchema()` type-check but throw "is not a function"
at runtime. Use the `z` builders instead (`z.email()`, `z.uuid()`, `z.url()`,
`z.toJSONSchema(schema)`), and the `z.schema` helpers to inspect a schema.

Do not import the `zod` package directly for this - a second zod copy makes
schemas structurally incompatible with every Alepha primitive. Stay on the
instances `z` hands you.
