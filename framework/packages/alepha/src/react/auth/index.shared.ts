export {
  type MfaChallenge,
  MfaRequiredError,
  type ProfileRequired,
  ProfileRequiredError,
} from "alepha/server/auth";

export * from "./hooks/useAuth.ts";
export * from "./services/PasskeyClient.ts";
export * from "./services/ReactAuth.ts";
export * from "./services/ReactAuthTransport.ts";
export * from "./services/ReactAuthQueryReset.ts";

// ---------------------------------------------------------------------------------------------------------------------

declare module "alepha" {
  interface Hooks {
    /**
     * Emitted by `ReactAuth.logout()` before it signs out: whatever the
     * browser keeps about the user (an offline copy) is dropped here, while
     * the page is still on screen.
     */
    "react:auth:logout:before": {};
  }
}
