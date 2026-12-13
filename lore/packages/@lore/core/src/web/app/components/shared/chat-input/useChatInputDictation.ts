import { useToast } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";

import type { I18n } from "../../../services/I18n.ts";
import {
  appendDictationText,
  type UseVoiceDictationResult,
  useVoiceDictation,
} from "./useVoiceDictation.ts";

/**
 * Dictation for a chat input whose text is plain state (#Q5088): each
 * finished phrase is appended to `value` through `setValue`, in the UI's
 * language, and a failure is toasted in the reader's words. A surface with
 * more to do on a phrase (Request Feedback) calls `useVoiceDictation`.
 */
export const useChatInputDictation = (
  value: () => string,
  setValue: (next: string) => void,
): UseVoiceDictationResult => {
  const { tr, lang } = useI18n<I18n, "en">();
  const toaster = useToast();
  return useVoiceDictation({
    lang,
    onFinal: (transcript) => setValue(appendDictationText(value(), transcript)),
    onError: (code) =>
      toaster.show(
        tr(
          code === "permission-denied"
            ? "feedback.request.dictationErrorPermission"
            : code === "no-microphone"
              ? "feedback.request.dictationErrorNoMic"
              : "feedback.request.dictationErrorNetwork",
        ),
        "danger",
      ),
  });
};
