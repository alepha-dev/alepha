# Contributing to Bay

Bay is one Go module. [AGENTS.md](./AGENTS.md) holds the rules of the code and
its contracts with the framework and Lore, and [DESIGN.md](./DESIGN.md) the
reasons behind its shape. The repository's
[contributing guide](../.github/CONTRIBUTING.md) applies here too.

## Working on Bay

CI's `check` job runs the whole suite on every push, so the push covers you.
For the tighter loop, the same steps run in a Linux container, because that is
the only place the whole suite compiles:

```bash
./test-linux.sh   # gofmt, vet, build, tests, cross-compile - reproduces the CI job
```

`go test ./...` on a Mac runs most of the suite, including the tests that
drive a real Docker daemon (they skip without one, and fail instead under
`BAY_REQUIRE_DOCKER=1`, as in CI and `test-linux.sh`). The host gauge in
`internal/connector` is `//go:build linux`, so only the container covers it.
Docker must be running.

### Testing ACME without a domain

Pebble is Let's Encrypt's test ACME server, running the real RFC 8555 locally:
account, order, challenge, issuance, renewal (ARI included).

```bash
GOBIN=/tmp/baybin go install github.com/letsencrypt/pebble/v2/cmd/pebble@latest
GOBIN=/tmp/baybin go install github.com/letsencrypt/pebble/v2/cmd/pebble-challtestsrv@latest

BAY_PEBBLE_BIN=/tmp/baybin go test ./internal/tlsconf/ -v
```

The test generates its own CA, starts Pebble and challtestsrv, obtains a real
certificate and verifies it resolves over SNI. Without Pebble on the `PATH` the
suite skips it, so a bare checkout stays green.

⚠️ Never add Pebble's CA to the system trust store: its private key is public.

⚠️ **The challenge ports have to be configurable and to agree with what is
announced to the CA.** Left at their defaults, CertMagic serves the challenge on
80/443 while the CA looks elsewhere, and the failure says only `connection
refused`. Hence `--acme-http-port` / `--acme-tls-port`.

For Let's Encrypt, **always staging first**
(`--acme-ca https://acme-staging-v02.api.letsencrypt.org/directory`). Production
quotas are shared and burn fast - and on `sslip.io` the quota is pooled across
every user of the domain.

## Structure

```
cmd/bay/          CLI + server + control API
internal/
  backup/         snapshot, verify, upload, prune
  control/        the unix socket the control API is reached through
  deploy/         untar, provisioning, release switch, rollback
  headers/        the _headers reader, shared with the TS one through testdata/
  health/         "is this app serving?", which is not "is a port open?"
  manifest/       manifest.json reading and validation
  proxy/          host routing, statics, reverse proxy
  runner/         instance lifecycle - Docker containers, blue/green candidates
  runtimes/       which runtime image an archive runs in, pinned by digest
  s3/             the S3-compatible client backups and app storage share
  schedule/       when a backup is due, and when one is stale
  state/          one JSON document, atomic writes, kept at 0600
  tlsconf/        CertMagic wiring, ACME, private-CA trust for tests
```
