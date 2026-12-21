/**
 * The mobile app as an OAuth client, the same on both sides: the server
 * declares it (`main.server.ts`), the app signs in as it.
 *
 * The redirect is the scheme of `capacitor({ scheme })` in
 * `alepha.config.ts`, always on `auth/callback`.
 */
export const loreMobileClient = {
  clientId: "lore-mobile",
  clientName: "Lore for iPhone and Android",
  redirectUris: ["app.alepha.lore://auth/callback"],
};
