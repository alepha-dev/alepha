# The `_headers` conformance fixture

One `_headers` file is applied by three kinds of host: Cloudflare, Bay, and the
app's own server. One reader implements it, `HeadersFileReader.ts`, which Bay
imports too, and `HeadersFileReader.spec.ts` runs this fixture against it.
`cases.json` says what a response carries after the rules; the cases were
checked against Cloudflare's own code when they were written.
