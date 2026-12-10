export interface SpeechRecognitionAlternative {
  readonly transcript: string;
}

export interface SpeechRecognitionResult {
  readonly isFinal: boolean;
  readonly length: number;
  readonly [index: number]: SpeechRecognitionAlternative | undefined;
}

export interface SpeechRecognitionResultList {
  readonly length: number;
  readonly [index: number]: SpeechRecognitionResult | undefined;
}

export interface SpeechRecognitionResultEvent {
  readonly resultIndex: number;
  readonly results: SpeechRecognitionResultList;
}

export interface SpeechRecognitionErrorEvent {
  readonly error: string;
}

export interface SpeechRecognitionInstance {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionResultEvent) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort?: () => void;
}

export type SpeechRecognitionConstructor = new () => SpeechRecognitionInstance;

export type VoiceDictationErrorCode =
  | "permission-denied"
  | "no-microphone"
  | "network";

interface SpeechRecognitionWindow {
  SpeechRecognition?: SpeechRecognitionConstructor;
  webkitSpeechRecognition?: SpeechRecognitionConstructor;
}

/**
 * Browser seam over the Web Speech API (`SpeechRecognition` /
 * `webkitSpeechRecognition`). Kept as an injectable provider so browser tests
 * substitute it through Alepha DI without mutating `window` or mocking globals.
 */
export class SpeechRecognitionProvider {
  protected getConstructor(): SpeechRecognitionConstructor | null {
    if (typeof window === "undefined") {
      return null;
    }
    const win = window as unknown as SpeechRecognitionWindow;
    return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
  }

  /**
   * Whether the current browser exposes the Web Speech API. Always returns
   * `false` on the server.
   */
  public isSupported(): boolean {
    return this.getConstructor() !== null;
  }

  /**
   * Instantiate a fresh recognition session, or `null` when unsupported.
   */
  public create(): SpeechRecognitionInstance | null {
    const Constructor = this.getConstructor();
    return Constructor ? new Constructor() : null;
  }
}
