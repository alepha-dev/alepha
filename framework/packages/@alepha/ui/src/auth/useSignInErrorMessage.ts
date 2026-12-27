import { useI18n } from "alepha/react/i18n";
import { HttpError } from "alepha/server";
import { SignInEmailError } from "alepha/server/auth";

/**
 * What the sign-in page says of a refused start or send: the reason the
 * address cannot get a code, in the page's language, or the server's own
 * sentence for any other 4xx (a captcha to solve, too many attempts).
 * `undefined` for anything else, which is ours and never shown as it is.
 */
export const useSignInErrorMessage = () => {
  const { tr } = useI18n();
  return (err: unknown): string | undefined => {
    if (err instanceof SignInEmailError) {
      return err.data.reason === "malformed"
        ? tr("auth.login.emailMalformed", {
            default: "Enter a valid email address",
          })
        : tr("auth.login.emailUnreachable", {
            default:
              "We cannot send an email to this address. Check it, or sign in another way.",
          });
    }
    return err instanceof HttpError && err.status < 500
      ? err.message
      : undefined;
  };
};
