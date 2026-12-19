import { useAlepha } from "alepha/react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import {
  type SpeechRecognitionInstance,
  SpeechRecognitionProvider,
  type VoiceDictationErrorCode,
} from "./SpeechRecognitionProvider.ts";

export interface UseVoiceDictationOptions {
  /**
   * BCP-47 language tag from the active UI locale. Falls back to
   * `navigator.language` when empty or omitted.
   */
  lang?: string;
  /**
   * Called whenever the recognizer finalizes one or more spoken segments.
   */
  onFinal: (transcript: string) => void;
  /**
   * Called when recognition fails with an actionable user-facing error.
   */
  onError: (code: VoiceDictationErrorCode) => void;
}

export interface UseVoiceDictationResult {
  /**
   * Whether the browser exposes the Web Speech API (`false` during SSR).
   */
  supported: boolean;
  /**
   * Whether a dictation session is currently recording.
   */
  listening: boolean;
  /**
   * Live unfinalized transcript for the phrase currently being spoken.
   */
  interim: string;
  /**
   * Start listening if idle.
   */
  start: () => void;
  /**
   * Stop listening gracefully, allowing a trailing final result flushed by
   * `recognition.stop()` to commit before `onend`.
   */
  stop: () => void;
  /**
   * Immediately tear down any active or stopping recognition session without
   * waiting for trailing events (used on unmount and form submission).
   */
  abort: () => void;
  /**
   * Toggle between listening and idle.
   */
  toggle: () => void;
}

const noopSubscribe = () => () => {};
const serverUnsupported = () => false;

/**
 * Append a dictated segment onto existing text, inserting a single space only
 * when the existing value does not already end in whitespace.
 */
export const appendDictationText = (
  current: string,
  segment: string,
): string => {
  const trimmed = segment.trim();
  if (!trimmed) return current;
  if (!current) return trimmed;
  return /\s$/.test(current) ? `${current}${trimmed}` : `${current} ${trimmed}`;
};

const mapRecognitionError = (error: string): VoiceDictationErrorCode | null => {
  if (error === "not-allowed" || error === "service-not-allowed") {
    return "permission-denied";
  }
  if (error === "audio-capture") {
    return "no-microphone";
  }
  if (error === "network") {
    return "network";
  }
  return null;
};

const detachHandlers = (recognition: SpeechRecognitionInstance) => {
  recognition.onresult = null;
  recognition.onerror = null;
  recognition.onend = null;
};

const terminateNow = (recognition: SpeechRecognitionInstance) => {
  detachHandlers(recognition);
  try {
    if (recognition.abort) {
      recognition.abort();
    } else {
      recognition.stop();
    }
  } catch {
    // Ignore cleanup errors on already-stopped sessions.
  }
};

/**
 * SSR-safe hook wrapping the browser-native Web Speech API for continuous
 * voice-to-text dictation. Uses {@link SpeechRecognitionProvider} via DI so
 * browser tests can drive recognition states deterministically.
 */
export const useVoiceDictation = (
  options: UseVoiceDictationOptions,
): UseVoiceDictationResult => {
  const alepha = useAlepha();
  const speech = useMemo(
    () =>
      alepha.has(SpeechRecognitionProvider)
        ? alepha.inject(SpeechRecognitionProvider)
        : undefined,
    [alepha],
  );
  const supported = useSyncExternalStore(
    noopSubscribe,
    () => speech?.isSupported() ?? false,
    serverUnsupported,
  );

  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState("");

  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const stoppingRef = useRef<SpeechRecognitionInstance | null>(null);
  const committedIndicesRef = useRef<Set<number>>(new Set());
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const abort = useCallback(() => {
    const active = recognitionRef.current;
    const stopping = stoppingRef.current;
    recognitionRef.current = null;
    stoppingRef.current = null;
    setListening(false);
    setInterim("");
    if (active) terminateNow(active);
    if (stopping && stopping !== active) terminateNow(stopping);
  }, []);

  const stop = useCallback(() => {
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    setListening(false);
    setInterim("");
    if (!recognition) return;
    // Keep `onresult` (for trailing `isFinal: true` segments) and `onend`
    // attached while `recognition.stop()` flushes buffered audio.
    if (stoppingRef.current && stoppingRef.current !== recognition) {
      terminateNow(stoppingRef.current);
    }
    stoppingRef.current = recognition;
    try {
      recognition.stop();
    } catch {
      detachHandlers(recognition);
      if (stoppingRef.current === recognition) {
        stoppingRef.current = null;
      }
    }
  }, []);

  const start = useCallback(() => {
    if (recognitionRef.current) return;
    if (stoppingRef.current) {
      terminateNow(stoppingRef.current);
      stoppingRef.current = null;
    }
    const recognition = speech?.create();
    if (!recognition) return;

    const browserLang =
      typeof navigator !== "undefined" ? navigator.language : "";
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = optionsRef.current.lang || browserLang || "";

    committedIndicesRef.current = new Set();
    recognitionRef.current = recognition;

    recognition.onresult = (event) => {
      const isActive = recognitionRef.current === recognition;
      const isStopping = stoppingRef.current === recognition;
      if (!isActive && !isStopping) return;

      const finalChunks: string[] = [];
      const interimChunks: string[] = [];

      // Scan from 0 rather than `event.resultIndex`: in continuous mode a
      // later result can update while an earlier index is still interim, and
      // tracking committed final indices prevents duplicate commits.
      for (let i = 0; i < event.results.length; i++) {
        const result = event.results[i];
        if (!result) continue;
        const transcript = (result[0]?.transcript ?? "").trim();
        if (!transcript) continue;

        if (result.isFinal) {
          if (!committedIndicesRef.current.has(i)) {
            committedIndicesRef.current.add(i);
            finalChunks.push(transcript);
          }
        } else if (isActive) {
          interimChunks.push(transcript);
        }
      }

      if (finalChunks.length > 0) {
        optionsRef.current.onFinal(finalChunks.join(" "));
      }
      if (isActive) {
        setInterim(interimChunks.join(" "));
      }
    };

    recognition.onerror = (event) => {
      const isActive = recognitionRef.current === recognition;
      const isStopping = stoppingRef.current === recognition;
      if (!isActive && !isStopping) return;

      const code = mapRecognitionError(event.error);
      detachHandlers(recognition);
      if (isActive) {
        recognitionRef.current = null;
        setListening(false);
        setInterim("");
      }
      if (isStopping) {
        stoppingRef.current = null;
      }
      try {
        recognition.stop();
      } catch {
        // Ignore if the browser already tore the session down.
      }
      if (isActive && code) {
        optionsRef.current.onError(code);
      }
    };

    recognition.onend = () => {
      detachHandlers(recognition);
      if (recognitionRef.current === recognition) {
        recognitionRef.current = null;
        setListening(false);
        setInterim("");
      }
      if (stoppingRef.current === recognition) {
        stoppingRef.current = null;
      }
    };

    setListening(true);
    setInterim("");

    try {
      recognition.start();
    } catch (error) {
      detachHandlers(recognition);
      recognitionRef.current = null;
      setListening(false);
      setInterim("");
      if (error instanceof Error && error.name === "NotAllowedError") {
        optionsRef.current.onError("permission-denied");
      }
    }
  }, [speech]);

  const toggle = useCallback(() => {
    if (recognitionRef.current) {
      stop();
    } else {
      start();
    }
  }, [start, stop]);

  useEffect(() => abort, [abort]);

  return {
    supported,
    listening,
    interim,
    start,
    stop,
    abort,
    toggle,
  };
};
