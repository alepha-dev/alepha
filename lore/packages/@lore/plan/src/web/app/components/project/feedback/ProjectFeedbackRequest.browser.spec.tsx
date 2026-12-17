import { Toaster } from "@alepha/ui";
import {
  appendDictationText,
  I18n,
  ShellExtensionRegistry,
  type SpeechRecognitionErrorEvent,
  type SpeechRecognitionInstance,
  SpeechRecognitionProvider,
  type SpeechRecognitionResultEvent,
  useVoiceDictation,
} from "@lore/core/web";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactAuth } from "alepha/react/auth";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter, ReactRouter } from "alepha/react/router";
import { currentUserAtom } from "alepha/security";
import { LinkProvider } from "alepha/server/links";
import { afterEach, describe, it } from "vitest";

import { PlanI18n } from "../../../services/PlanI18n.ts";
import { FeedbackSubmitShortcut } from "./FeedbackSubmitShortcut.ts";
import ProjectFeedbackRequest from "./ProjectFeedbackRequest.tsx";
import { readDraftFromQuery } from "./readDraftFromQuery.ts";

describe("readDraftFromQuery", () => {
  const manyTags = (count: number) => {
    const query = new URLSearchParams();
    for (let i = 0; i < count; i++) {
      query.append("tags", `tag-${i}`);
    }
    return query;
  };

  /**
   * `feedbackBodySchema` refuses a 21st tag, so a link carrying 20 and a `type`
   * used to fill a form whose submit could only fail.
   */
  it("keeps to the 20 tags the server takes, `type` included", ({ expect }) => {
    const query = manyTags(20);
    query.set("type", "bug");

    const { tags } = readDraftFromQuery(query);

    expect(tags).toHaveLength(20);
    expect(tags?.[0]).toBe("bug");
    expect(tags).not.toContain("tag-19");
  });

  it("cuts a longer list to 20 with no `type`", ({ expect }) => {
    const { tags } = readDraftFromQuery(manyTags(25));

    expect(tags).toHaveLength(20);
    expect(tags?.at(-1)).toBe("tag-19");
  });

  it("does not add a `type` already among the tags", ({ expect }) => {
    const query = new URLSearchParams("tags=feature&type=feature");

    expect(readDraftFromQuery(query).tags).toEqual(["feature"]);
  });

  /**
   * A host page hands a passage over as `text` (#Q4890): it seeds the
   * message, held to the sigil's cap.
   */
  it("reads the pre-filled message from `text`, trimmed and capped", ({
    expect,
  }) => {
    expect(
      readDraftFromQuery(new URLSearchParams({ text: "  a passage  " })).text,
    ).toBe("a passage");
    expect(
      readDraftFromQuery(new URLSearchParams({ text: "x".repeat(5000) })).text,
    ).toHaveLength(2000);
    expect(readDraftFromQuery(new URLSearchParams("text=")).text).toBe(
      undefined,
    );
  });
});

/**
 * The Submit feedback form's shortcut (#Q4453), on a form wired the way the
 * page wires it.
 */
describe("FeedbackSubmitShortcut", () => {
  afterEach(() => cleanup());

  const mount = (busy: boolean) => {
    const submitted: string[] = [];
    render(
      <form
        onSubmit={(event) => {
          event.preventDefault();
          submitted.push("submit");
        }}
      >
        <textarea
          aria-label="message"
          onKeyDown={(event) => FeedbackSubmitShortcut.onKeyDown(event, busy)}
        />
      </form>,
    );
    return { submitted, field: screen.getByLabelText("message") };
  };

  it("submits on Cmd+Enter and on Ctrl+Enter", ({ expect }) => {
    const { submitted, field } = mount(false);
    fireEvent.keyDown(field, { key: "Enter", metaKey: true });
    fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
    expect(submitted).toEqual(["submit", "submit"]);
  });

  it("leaves a plain Enter to the message, as a new line", ({ expect }) => {
    const { submitted, field } = mount(false);
    const plain = fireEvent.keyDown(field, { key: "Enter" });
    // Not prevented: the textarea takes its new line.
    expect(plain).toBe(true);
    expect(submitted).toEqual([]);
  });

  it("does not submit while the form is busy", ({ expect }) => {
    const { submitted, field } = mount(true);
    fireEvent.keyDown(field, { key: "Enter", metaKey: true });
    expect(submitted).toEqual([]);
  });
});

class FakeSpeechRecognition implements SpeechRecognitionInstance {
  public continuous = false;
  public interimResults = false;
  public lang = "";
  public onresult: ((event: SpeechRecognitionResultEvent) => void) | null =
    null;
  public onerror: ((event: SpeechRecognitionErrorEvent) => void) | null = null;
  public onend: (() => void) | null = null;
  public started = 0;
  public stopped = 0;
  public aborted = 0;

  public start() {
    this.started += 1;
  }

  public stop() {
    this.stopped += 1;
  }

  public abort() {
    this.aborted += 1;
  }

  public emitResult(
    segments: Array<{ transcript: string; isFinal: boolean }>,
    resultIndex = 0,
  ) {
    const list: Record<
      number,
      { isFinal: boolean; length: number; 0: { transcript: string } }
    > & {
      length: number;
    } = { length: segments.length };
    segments.forEach((segment, index) => {
      list[index] = {
        isFinal: segment.isFinal,
        length: 1,
        0: { transcript: segment.transcript },
      };
    });
    this.onresult?.({ resultIndex, results: list });
  }

  public emitError(error: string) {
    this.onerror?.({ error });
  }

  public emitEnd() {
    this.onend?.();
  }
}

class FakeSpeechRecognitionProvider extends SpeechRecognitionProvider {
  public supported = true;
  public instances: FakeSpeechRecognition[] = [];

  public override isSupported(): boolean {
    return this.supported;
  }

  public override create(): SpeechRecognitionInstance | null {
    if (!this.supported) return null;
    const instance = new FakeSpeechRecognition();
    this.instances.push(instance);
    return instance;
  }
}

class FakeFeedbackLinkProvider extends LinkProvider {
  public submitted: Array<{
    projectId: number;
    body: Record<string, unknown>;
  }> = [];
  public uploaded: File[] = [];
  private nextFileId = 1;

  // matches the real client's own loose virtual-action shape
  override client(): any {
    const handlers: Record<string, any> = {
      feedbackContext: async () => ({
        projectId: 7,
        title: "Acme",
        maxAttachments: 10,
        maxFileSizeMb: 10,
      }),
      uploadFeedbackAttachment: async (input: {
        params: { projectId: number };
        body: { file: File };
      }) => {
        this.uploaded.push(input.body.file);
        const id = `file-${this.nextFileId++}`;
        return {
          id,
          name: input.body.file.name,
          size: input.body.file.size,
          mimeType: input.body.file.type || "application/octet-stream",
        };
      },
      submitFeedback: async (input: {
        params: { projectId: number };
        body: Record<string, unknown>;
      }) => {
        this.submitted.push({
          projectId: input.params.projectId,
          body: input.body,
        });
        return { id: 1 };
      },
    };
    return new Proxy(handlers, {
      get: (target, prop: string) => {
        const own = target[prop];
        if (own) {
          own.can ??= () => true;
          return own;
        }
        const fallback: any = async () =>
          Object.assign([], { content: [], items: [] });
        fallback.can = () => true;
        return fallback;
      },
    });
  }
}

class RequestTestRouter {
  public readonly home = $page({
    path: "/",
    component: () => null,
  });

  public readonly projectFeedbackRequest = $page({
    path: "/:projectSlug/request",
    component: () => null,
  });

  public readonly projectFeedback = $page({
    path: "/:projectSlug/feedback",
    component: () => null,
  });
}

describe("appendDictationText", () => {
  it("joins dictated segments with a single space only when needed", ({
    expect,
  }) => {
    expect(appendDictationText("", "hello world")).toBe("hello world");
    expect(appendDictationText("Hello", "world")).toBe("Hello world");
    expect(appendDictationText("Hello ", "world")).toBe("Hello world");
    expect(appendDictationText("Line 1\n", "Line 2")).toBe("Line 1\nLine 2");
    expect(appendDictationText("Hello", "   ")).toBe("Hello");
  });
});

describe("ProjectFeedbackRequest - voice dictation", () => {
  const activeApps: Alepha[] = [];

  afterEach(async () => {
    cleanup();
    while (activeApps.length > 0) {
      await activeApps.pop()?.stop();
    }
  });

  const mountRequest = async (opts?: {
    supported?: boolean;
    lang?: "en" | "fr";
  }) => {
    const alepha = Alepha.create({
      env: { LOG_LEVEL: "error" },
    })
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeFeedbackLinkProvider })
      .with({
        provide: SpeechRecognitionProvider,
        use: FakeSpeechRecognitionProvider,
      })
      .with(ShellExtensionRegistry)
      .with(AlephaReact)
      .with(AlephaReactAuth)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter)
      .with(RequestTestRouter);

    alepha.inject(I18n);
    alepha.inject(PlanI18n);
    const speech = alepha.inject(FakeSpeechRecognitionProvider);
    speech.supported = opts?.supported ?? true;

    activeApps.push(alepha);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang(opts?.lang ?? "en");
    alepha.store.set(currentUserAtom, {
      id: "00000000-0000-4000-8000-000000000001",
      name: "Alice",
      email: "alice@example.com",
      roles: ["user"],
    } as never);

    const router = alepha.inject(ReactRouter);
    await router.push("/acme/request");

    const view = render(
      <AlephaContext.Provider value={alepha}>
        <Toaster />
        <ProjectFeedbackRequest />
      </AlephaContext.Provider>,
    );

    const textarea = (await view.findByRole("textbox")) as HTMLTextAreaElement;
    return {
      alepha,
      speech,
      links: alepha.inject(FakeFeedbackLinkProvider),
      view,
      textarea,
    };
  };

  it("hides the microphone button when the Web Speech API is unavailable", async ({
    expect,
  }) => {
    const { view } = await mountRequest({ supported: false });

    expect(view.queryByTestId("feedback-dictate-button")).toBeNull();
  });

  it("streams interim text and commits final segments into form.input.message preserving existing text", async ({
    expect,
  }) => {
    const { view, speech, textarea } = await mountRequest({ lang: "en" });

    fireEvent.change(textarea, { target: { value: "Existing note" } });

    const dictate = view.getByTestId("feedback-dictate-button");
    expect(dictate.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(dictate);

    expect(speech.instances).toHaveLength(1);
    const session = speech.instances[0];
    expect(session.continuous).toBe(true);
    expect(session.interimResults).toBe(true);
    expect(session.lang).toBe("en");
    expect(session.started).toBe(1);
    expect(dictate.getAttribute("aria-pressed")).toBe("true");
    expect(view.getByTestId("feedback-dictation-status").textContent).toContain(
      "Listening",
    );

    act(() => {
      session.emitResult([{ transcript: "broken button", isFinal: false }], 0);
    });
    expect(view.getByTestId("feedback-dictation-status").textContent).toBe(
      "broken button",
    );
    expect(textarea.value).toBe("Existing note");

    // Advancing resultIndex while index 0 is still interim keeps both interim
    // segments visible in the live strip.
    act(() => {
      session.emitResult(
        [
          { transcript: "broken button", isFinal: false },
          { transcript: "in settings", isFinal: false },
        ],
        1,
      );
    });
    expect(view.getByTestId("feedback-dictation-status").textContent).toBe(
      "broken button in settings",
    );

    act(() => {
      session.emitResult([{ transcript: "broken button", isFinal: true }], 0);
    });
    expect(textarea.value).toBe("Existing note broken button");

    // Re-emitting from resultIndex 0 (a common browser quirk) does not duplicate
    // already-committed final indices.
    act(() => {
      session.emitResult(
        [
          { transcript: "broken button", isFinal: true },
          { transcript: "on mobile", isFinal: true },
        ],
        0,
      );
    });
    expect(textarea.value).toBe("Existing note broken button on mobile");

    // Clicking again stops dictation, hides the active indicator, and still
    // commits a trailing final segment flushed by recognition.stop() before onend.
    fireEvent.click(dictate);
    expect(session.stopped).toBe(1);
    expect(dictate.getAttribute("aria-pressed")).toBe("false");
    expect(view.queryByTestId("feedback-dictation-status")).toBeNull();

    act(() => {
      session.emitResult(
        [
          { transcript: "broken button", isFinal: true },
          { transcript: "on mobile", isFinal: true },
          { transcript: "after reload", isFinal: true },
        ],
        2,
      );
      session.emitEnd();
    });
    expect(textarea.value).toBe(
      "Existing note broken button on mobile after reload",
    );
  });

  it("uses the active Lore i18n locale for recognition language", async ({
    expect,
  }) => {
    const { view, speech } = await mountRequest({ lang: "fr" });

    fireEvent.click(view.getByTestId("feedback-dictate-button"));
    expect(speech.instances[0].lang).toBe("fr");
  });

  it("falls back to navigator.language when no locale lang is passed", async ({
    expect,
  }) => {
    const alepha = Alepha.create({
      env: { LOG_LEVEL: "error" },
    }).with({
      provide: SpeechRecognitionProvider,
      use: FakeSpeechRecognitionProvider,
    });
    const speech = alepha.inject(FakeSpeechRecognitionProvider);
    speech.supported = true;
    activeApps.push(alepha);
    await alepha.start();

    const { result } = renderHook(
      () =>
        useVoiceDictation({
          lang: "",
          onFinal: () => {},
          onError: () => {},
        }),
      {
        wrapper: ({ children }) => (
          <AlephaContext.Provider value={alepha}>
            {children}
          </AlephaContext.Provider>
        ),
      },
    );

    act(() => {
      result.current.start();
    });

    expect(speech.instances[0].lang).toBe(navigator.language);
  });

  it("aborts active dictation and preserves live interim text when the form submits", async ({
    expect,
  }) => {
    const { view, speech, links, textarea } = await mountRequest();

    fireEvent.click(view.getByTestId("feedback-dictate-button"));
    const session = speech.instances[0];
    act(() => {
      session.emitResult(
        [
          { transcript: "Voice bug report", isFinal: true },
          { transcript: "with trailing speech", isFinal: false },
        ],
        0,
      );
    });
    expect(textarea.value).toBe("Voice bug report");

    fireEvent.click(view.getByRole("button", { name: "Submit feedback" }));

    await waitFor(() => expect(links.submitted).toHaveLength(1));
    expect(session.aborted).toBe(1);
    expect(links.submitted[0].body.description).toBe(
      "Voice bug report with trailing speech",
    );
  });

  it("aborts an active dictation session on unmount", async ({ expect }) => {
    const { view, speech } = await mountRequest();

    fireEvent.click(view.getByTestId("feedback-dictate-button"));
    const session = speech.instances[0];
    expect(session.aborted).toBe(0);

    view.unmount();
    expect(session.aborted).toBe(1);
  });

  it("shows localized error toasts and returns to idle on permission, audio-capture, and network errors", async ({
    expect,
  }) => {
    const { view, speech } = await mountRequest({ lang: "en" });

    const cases: Array<{ error: string; expectedText: string }> = [
      {
        error: "not-allowed",
        expectedText:
          "Microphone access was denied. Allow microphone permission in your browser to dictate.",
      },
      {
        error: "service-not-allowed",
        expectedText:
          "Microphone access was denied. Allow microphone permission in your browser to dictate.",
      },
      {
        error: "audio-capture",
        expectedText: "No microphone was found on this device.",
      },
      {
        error: "network",
        expectedText: "Voice dictation failed due to a network error.",
      },
    ];

    for (const testCase of cases) {
      const dictate = view.getByTestId("feedback-dictate-button");
      fireEvent.click(dictate);
      const session = speech.instances.at(-1)!;
      expect(dictate.getAttribute("aria-pressed")).toBe("true");

      act(() => {
        session.emitError(testCase.error);
      });

      expect(dictate.getAttribute("aria-pressed")).toBe("false");
      expect(view.queryByTestId("feedback-dictation-status")).toBeNull();
      const matches = await screen.findAllByText(testCase.expectedText);
      expect(matches.length).toBeGreaterThan(0);
    }
  });

  it("opens the + Add context menu with Files and shows uploaded thumbnails in the top strip", async ({
    expect,
  }) => {
    const { view, links, textarea } = await mountRequest({ lang: "en" });

    // No attachment strip before any file is added, and no paste-hint prose.
    expect(view.queryByTestId("feedback-attachments-strip")).toBeNull();
    expect(view.queryByText(/paste a screenshot/i)).toBeNull();

    // Clicking `+` opens the "Add context" menu with "Files".
    fireEvent.click(view.getByTestId("feedback-add-context"));
    expect(await screen.findByText("Add context")).toBeTruthy();
    expect(screen.getByTestId("feedback-add-files").textContent).toContain(
      "Files",
    );

    // Picking an image and a log file uploads both into the top strip.
    const fileInput = view.container.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
    const png = new File(["png-bytes"], "screenshot.png", {
      type: "image/png",
    });
    const log = new File(["log-bytes"], "trace.log", { type: "text/plain" });
    fireEvent.change(fileInput, { target: { files: [png, log] } });

    const strip = await view.findByTestId("feedback-attachments-strip");
    await waitFor(() => expect(links.uploaded).toHaveLength(2));
    expect(
      view.getByRole("button", { name: "Open screenshot.png full size" }),
    ).toBeTruthy();
    expect(strip.textContent).toContain("trace.log");

    // Removing the non-image file leaves the image attached; submitting sends
    // only the remaining attachment id.
    const removeButtons = view.getAllByRole("button", {
      name: "Remove attachment",
    });
    expect(removeButtons).toHaveLength(2);
    fireEvent.click(removeButtons[1]);
    expect(strip.textContent).not.toContain("trace.log");

    fireEvent.change(textarea, { target: { value: "Screenshot attached" } });
    fireEvent.click(view.getByTestId("feedback-submit-button"));

    await waitFor(() => expect(links.submitted).toHaveLength(1));
    expect(links.submitted[0].body.attachments).toEqual(["file-1"]);
  });
});
