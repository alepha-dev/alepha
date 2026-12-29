import { defineConfig } from "alepha/cli/config";

export default defineConfig({
  // Dev ports live in the 33xx band, where no browser test runs.
  // The Keycloak realm in `keycloak/acme-realm.json` allows this port as a
  // redirect URI, so moving it means editing the realm too.
  dev: { port: 3316 },
  // CI needs no Keycloak: the tests sign in against the mock identity provider
  // of `alepha/testing/oidc`, which imitates `keycloak/acme-realm.json`.
  e2e: {
    servers: {
      idp: {
        command: "node e2e/mock-idp.ts",
        path: "/realms/acme/.well-known/openid-configuration",
        env: (e2e) => ({ IDP_PORT: `${e2e.port("idp")}` }),
      },
    },
    env: (e2e) => ({
      OIDC_ISSUER: `http://127.0.0.1:${e2e.port("idp")}/realms/acme`,
      OIDC_CLIENT_ID: "acme-web",
    }),
  },
});
