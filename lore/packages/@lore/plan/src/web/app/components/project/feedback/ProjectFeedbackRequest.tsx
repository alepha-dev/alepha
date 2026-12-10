import {
  SIGIL_FEEDBACK_READY_MESSAGE,
  SIGIL_FEEDBACK_SUBMITTED_MESSAGE,
  SIGIL_FEEDBACK_TRAIL_MESSAGE,
} from "@alepha/lore/sigil";
import {
  Button,
  Card,
  CardContent,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
  FileImage,
  Textarea,
  TextLink,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  UserAvatar,
  useToast,
} from "@alepha/ui";
import {
  AttachmentLightbox,
  displayName,
  type I18n,
  PageHeader,
  ProjectIcon,
  userProjectsAtom,
} from "@lore/core/web";
import { z } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import {
  useAction,
  useClient,
  useInject,
  useQuery,
  useStore,
} from "alepha/react";
import { useAuth } from "alepha/react/auth";
import { useFieldValue, useForm, useFormState } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { useRouter, useRouterState } from "alepha/react/router";
import { isHttpError } from "alepha/server";
import {
  ArrowLeft,
  ArrowRight,
  Loader2,
  Mic,
  Paperclip,
  Plus,
  X,
} from "lucide-react";
import {
  type KeyboardEvent,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import type { FeedbackController } from "../../../../../api/controllers/FeedbackController.ts";
import type { FeedbackSource } from "../../../../../api/schemas/feedbackSourceSchema.ts";
import {
  type FeedbackTrail,
  feedbackTrailSchema,
  newestFeedbackTrail,
} from "../../../../../api/schemas/feedbackTrailSchema.ts";
import { FeedbackSubmitShortcut } from "./FeedbackSubmitShortcut.ts";
import { type DraftContext, readDraftFromQuery } from "./readDraftFromQuery.ts";
import { appendDictationText, useVoiceDictation } from "./useVoiceDictation.ts";

// Renamed from "lor.petition.draft" in the 2026-08 great rename (Task 4).
// Unlike the attachment bucket name (see FeedbackRateLimiter.ATTACHMENT_BUCKET),
// this key is not storage state — it only ever holds a draft in flight
// across an OAuth round-trip — so renaming it is safe. The one cost: any
// draft saved under the old key at deploy time is silently discarded once,
// since nothing reads it back under the new name.
const DRAFT_STORAGE_KEY = "lor.feedback.draft";
/**
 * Used only until `feedbackContext` answers — the server owns both caps (see
 * `feedbackOptionsAtom`) and the form quotes whatever it returns. Kept as a
 * fallback rather than gating the attachment UI on the fetch: the context call
 * is allowed to fail without breaking the form, and an attach button that
 * never appears would be a worse failure than one whose stated cap is briefly
 * the default.
 */
const DEFAULT_MAX_FILES = 10;
type Attachment = {
  id: string;
  name: string;
  size: number;
  mimeType: string;
};

type ProjectContext = {
  /**
   * The integer id `submitFeedback` and `uploadFeedbackAttachment` take. The
   * URL carries the slug, and this page is outside the project route layout,
   * so `feedbackContext` is the only place the id can come from.
   */
  projectId: number;
  title: string;
  icon?: string | null;
  maxAttachments: number;
  maxFileSizeMb: number;
};

/**
 * Pull tag prefill from the URL into sessionStorage as soon as the page
 * mounts, then clean the URL via `history.replaceState`. Keeping the data in
 * sessionStorage (rather than the URL or localStorage) means: (a) it survives
 * the Google login redirect on the same tab, (b) it doesn't leak through
 * browser history or server logs, (c) it's automatically scoped to this tab
 * and cleared when the tab closes.
 */
const useDraftAutofill = (projectId: string) => {
  const key = `${DRAFT_STORAGE_KEY}.${projectId}`;
  const [draft, setDraft] = useState<DraftContext>({});

  useEffect(() => {
    if (typeof window === "undefined") return;

    const query = new URLSearchParams(window.location.search);
    const fromQuery = readDraftFromQuery(query);

    if (Object.keys(fromQuery).length > 0) {
      window.sessionStorage.setItem(key, JSON.stringify(fromQuery));
      const cleanUrl = `${window.location.pathname}${window.location.hash}`;
      window.history.replaceState(null, "", cleanUrl);
      // Reads `window.location` and `sessionStorage` and rewrites the URL — all
      // client-only, so the draft cannot be seeded during render without breaking
      // hydration.
      // oxlint-disable-next-line react/set-state-in-effect
      setDraft(fromQuery);
      return;
    }

    const stored = window.sessionStorage.getItem(key);
    if (stored) {
      try {
        setDraft(JSON.parse(stored) as DraftContext);
      } catch {
        // ignore corrupt draft
      }
    }
  }, [key]);

  const clear = () => {
    if (typeof window !== "undefined") {
      window.sessionStorage.removeItem(key);
    }
  };

  return { draft, clear };
};

const ProjectFeedbackRequest = () => {
  const { tr, lang } = useI18n<I18n, "en">();
  const dateTime = useInject(DateTimeProvider);
  const router = useRouter();
  const meRouter = useRouter();
  const auth = useAuth();
  const feedbackApi = useClient<FeedbackController>();
  const toaster = useToast();

  const routerState = useRouterState();
  const projectSlug = String(routerState.params.projectSlug ?? "");

  // This page sits outside the project layout, so it has no sidebar: a
  // member who came from the project's own "+" had no way back but the
  // browser's. A way back to the project is offered to a member only (the membership list
  // the shell already holds), and never inside the sigil popup, where a
  // client-side navigation would replace the form in a chrome-less window.
  // `window.name` is read on the client only: the page server-renders, and
  // the server snapshot (`false`) is what hydration compares against.
  const [overview] = useStore(userProjectsAtom);
  const memberProject = overview?.projects.find((p) => p.slug === projectSlug);
  const inPopup = useSyncExternalStore(
    ProjectFeedbackRequestPopup.subscribe,
    ProjectFeedbackRequestPopup.read,
    ProjectFeedbackRequestPopup.server,
  );
  // An arrow before the title and its line, over a plain `href`, so leaving
  // the form is a page load into the project, not a client-side swap of this
  // out-of-layout page. Named for what it does, since it shows no text.
  const backLink =
    memberProject && !inPopup ? (
      <Button
        variant="minimal"
        size="icon"
        className="shrink-0"
        nativeButton={false}
        aria-label={tr("feedback.request.backToProject")}
        title={tr("feedback.request.backToProject")}
        render={
          <a href={router.path("project", { params: { projectSlug } })} />
        }
      >
        <ArrowLeft className="size-4 rtl:-scale-x-100" />
      </Button>
    ) : null;

  // Keyed on the slug rather than the integer id: the id is not known until
  // `feedbackContext` answers, and a draft is transient `sessionStorage` for
  // one tab. Nothing survives from the old `/p/:id/request` URLs anyway — they
  // are gone, so no draft written under an id key is reachable any more.
  const { draft, clear: clearDraft } = useDraftAutofill(projectSlug);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [uploadingCount, setUploadingCount] = useState(0);
  // The image opened full size from its thumbnail (#Q3604), to check it is
  // the right screenshot before sending.
  const [zoomed, setZoomed] = useState<string | null>(null);
  // Tags are an internal triage taxonomy — never typed by the reporter.
  // They are seeded from query params (a "Feedback" button opening
  // `/request?tags=bug`) and kept in state only to ride along on submit.
  const [tags, setTags] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // The submit handler is closed over by `FormModel` at first render (the
  // `useForm` `FormModel` is built once via `useMemo([])` — passing non-empty
  // `deps` would rebuild the model and wipe user-typed values). At first
  // render the draft, attachments and tags are all still empty — they are
  // populated asynchronously by effects. To let the frozen handler see live
  // values, mirror everything it needs into a ref that is refreshed on every
  // render.
  // The trail the sigil button hands over (#Q4038), when this page is its
  // popup and the button answered.
  const [trail, setTrail] = useState<FeedbackTrail | undefined>();
  const liveRef = useRef<{
    attachments: Attachment[];
    tags: string[];
    source?: FeedbackSource;
    trail?: FeedbackTrail;
    /**
     * Resolved asynchronously by `feedbackContext`, so it rides the ref for the
     * same reason as everything else here: the submit handler is frozen at
     * first render, when the context has not answered yet.
     */
    projectId?: number;
    /**
     * Aborts any active voice dictation session before the form submits, and
     * carries any unfinalized interim transcript so submitting mid-sentence
     * does not drop spoken text.
     */
    abortDictation?: () => void;
    interimDictation?: string;
  }>({
    attachments,
    tags,
    source: draft.source,
  });
  liveRef.current = {
    attachments,
    tags,
    source: draft.source,
    trail,
  };

  // Opened as the sigil's popup, ask the page that opened it for its trail
  // (#Q4038). Checked both ways: the request goes to the origin of the page
  // the report is about, and only an answer from that window and that
  // origin is read. No opener, or no answer, and the form has no trail.
  const hostUrl = draft.source?.hostUrl;
  useEffect(() => {
    if (typeof window === "undefined" || !hostUrl) return;
    if (window.name !== "lore-feedback" || !window.opener) return;
    let origin: string;
    try {
      origin = new URL(hostUrl).origin;
    } catch {
      return;
    }
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window.opener || event.origin !== origin) return;
      if (event.data?.type !== SIGIL_FEEDBACK_TRAIL_MESSAGE) return;
      const parsed = feedbackTrailSchema.safeParse(event.data.trail);
      if (parsed.success) setTrail(newestFeedbackTrail(parsed.data));
    };
    window.addEventListener("message", onMessage);
    window.opener.postMessage({ type: SIGIL_FEEDBACK_READY_MESSAGE }, origin);
    return () => window.removeEventListener("message", onMessage);
  }, [hostUrl]);

  const [seededTags, setSeededTags] = useState(draft.tags);
  if (draft.tags !== seededTags) {
    setSeededTags(draft.tags);
    if (draft.tags && draft.tags.length > 0) {
      setTags(draft.tags);
    }
  }

  // Fetch minimal project info to show "submitting to X" on the form. This
  // page is a top-level route with no project data; the endpoint is gated
  // like `submitFeedback` (any logged-in user, feedback feature on). A
  // failed/pending fetch just hides the project side — never breaks the form.
  //
  // A keyed `useQuery` (#E59, #Q2328), handled: the page renders its own
  // closed and error states, so the root `ActionErrorToaster` stays quiet.
  const contextQuery = useQuery(
    {
      key: ["feedback-context", projectSlug],
      enabled: !!auth.user && !!projectSlug,
      handler: () =>
        feedbackApi.feedbackContext({ params: { slug: projectSlug } }),
      onError: () => {},
    },
    [feedbackApi, auth.user, projectSlug],
  );
  const project: ProjectContext | null = contextQuery.error
    ? null
    : (contextQuery.data ?? null);
  // Undefined until the context resolves. Every write path below is guarded on
  // it — the form cannot submit to a project it has not identified yet.
  const projectId = project?.projectId;
  // Declared after `liveRef` is rebuilt above, so it has to be set separately.
  liveRef.current.projectId = projectId;
  const maxFiles = project?.maxAttachments ?? DEFAULT_MAX_FILES;
  // The context fetch is the form's only source of the integer project id, so
  // its failure must not leave the form rendered: every action would funnel
  // into the `projectId === undefined` guards and die silently — Cmd+V, the
  // Attach button, drag-drop, submit, all no-ops with no feedback. "closed"
  // (the module is off, or the slug is stale) and "error" (transient) render
  // different messages because they call for different user reactions.
  const contextState: "loading" | "ready" | "closed" | "error" = project
    ? "ready"
    : contextQuery.error
      ? isHttpError(contextQuery.error, 403) ||
        isHttpError(contextQuery.error, 404)
        ? "closed"
        : "error"
      : "loading";

  // One free-text field. Client schema stays looser than the server's — a
  // `minLength` here would fail validation at form-construction time (empty
  // initial value). The server (`feedbackBodySchema`) enforces real bounds.
  // No type picker: it was removed as confusing. A `?type=` from the embed
  // still reaches the report, folded into its tags by `readDraftFromQuery`.
  const form = useForm({
    schema: z.object({
      message: z.string().max(10_000),
    }),
    initialValues: { message: "" },
    handler: async (body) => {
      const pendingInterim = liveRef.current.interimDictation ?? "";
      liveRef.current.abortDictation?.();
      // Read live state through the ref — the handler closure itself is
      // frozen at first render, when these were all still empty.
      const { attachments, tags, source, trail } = liveRef.current;
      // No catch (#E59, #Q2328): a refused submit is the server's sentence,
      // toasted by the root `ActionErrorToaster`, and the form keeps what
      // was typed.
      const attachmentIds = attachments.map((a) => a.id);

      // The reporter writes one free-text blob. Derive a short title from
      // its first non-empty line so the owner's triage inbox has a
      // per-row label; `description` keeps the full text.
      const combined = appendDictationText(body.message, pendingInterim);
      if (pendingInterim && combined !== body.message) {
        form.input.message.set(combined);
      }
      const message = combined.trim();
      const firstLine =
        message
          .split("\n")
          .map((line) => line.trim())
          .find((line) => line.length > 0) ?? message;

      // The id arrives with `feedbackContext`, so a submit fired before that
      // resolved (or after it failed) has no project to post to. The form is
      // only reachable with the context panel rendered, so this is a guard
      // rather than a state the user can sit in.
      const target = liveRef.current.projectId;
      if (target === undefined) {
        toaster.show(tr("feedback.request.error"), "danger");
        return;
      }

      await feedbackApi.submitFeedback({
        params: { projectId: target },
        body: {
          title: firstLine.slice(0, 120),
          description: message,
          attachments: attachmentIds,
          // No fallback tag: a generic `feedback` on every untagged item
          // said nothing in the inbox.
          tags,
          // The trail rides along whenever the opener sent one (#Q4106);
          // the report page shows it to the owner.
          source: source && trail ? { ...source, trail } : source,
        },
      });
      clearDraft();

      // Opened as the sigil feedback popup (`window.open(..., "lore-feedback")`)?
      // Tell the host page's feedback button to flash a thank-you, then close
      // instantly instead of navigating to the in-popup status page.
      if (
        typeof window !== "undefined" &&
        window.name === "lore-feedback" &&
        window.opener
      ) {
        window.opener.postMessage(
          { type: SIGIL_FEEDBACK_SUBMITTED_MESSAGE },
          "*",
        );
        window.close();
        return;
      }

      toaster.show(tr("feedback.request.success"), "success");

      // A member lands back in the project, on the inbox the report just
      // joined; an outside reporter on their cross-project feedback list, the
      // account dialog's Feedback section, opened by its link form.
      if (memberProject && !inPopup) {
        await router.push("projectFeedback", { params: { projectSlug } });
        return;
      }
      await meRouter.push("/?account=feedback");
    },
  });
  const { loading: submitting } = useFormState(form, ["loading"]);
  const [message, setMessage] = useFieldValue(form.input.message);
  const { error: messageError } = useFormState(form.input.message, ["error"]);

  const dictation = useVoiceDictation({
    lang,
    onFinal: (transcript) => {
      const current = String(form.currentValues.message ?? "");
      form.input.message.set(appendDictationText(current, transcript));
    },
    onError: (code) => {
      const key =
        code === "permission-denied"
          ? "feedback.request.dictationErrorPermission"
          : code === "no-microphone"
            ? "feedback.request.dictationErrorNoMic"
            : "feedback.request.dictationErrorNetwork";
      toaster.show(tr(key), "danger");
    },
  });
  liveRef.current.abortDictation = dictation.abort;
  liveRef.current.interimDictation = dictation.interim;

  // A passage the host page handed over (the sigil's `text`) seeds the
  // message once the draft is read. It is only the starting point: the
  // reporter edits it and sends the form, which never submits on its own.
  // `keepDirty` leaves alone anything already typed.
  const draftText = draft.text;
  useEffect(() => {
    if (draftText)
      form.setInitialValues({ message: draftText }, { keepDirty: true });
  }, [form, draftText]);

  /**
   * Upload the picked, dropped or pasted files, one after another.
   *
   * A `useAction` (#E59, #Q2328) whose `loading` is the upload's busy state.
   * It keeps its per-file catch on purpose: one refused file (a type the
   * server does not take, a size over the cap) must not stop the others, so
   * each refusal is toasted with the server's message and the loop goes on.
   */
  const uploadAction = useAction<[files: File[]], void>(
    {
      handler: async (_ctx, files) => {
        if (files.length === 0) return;
        // Attachments are addressed by the integer project id, which only
        // exists once `feedbackContext` has answered. The attach control is
        // rendered from the same state, so this is unreachable in practice.
        if (projectId === undefined) return;
        if (attachments.length + files.length > maxFiles) {
          toaster.show(
            tr("feedback.request.tooManyFiles", { args: [String(maxFiles)] }),
            "danger",
          );
          return;
        }
        setUploadingCount(files.length);
        try {
          for (const file of files) {
            try {
              const result = await feedbackApi.uploadFeedbackAttachment({
                params: { projectId },
                body: { file },
              });
              setAttachments((prev) => [...prev, result]);
            } catch (error) {
              toaster.show(
                error instanceof Error ? error.message : String(error),
                "danger",
              );
            } finally {
              setUploadingCount((n) => Math.max(0, n - 1));
            }
          }
        } finally {
          setUploadingCount(0);
          if (inputRef.current) inputRef.current.value = "";
        }
      },
    },
    [feedbackApi, projectId, attachments.length, maxFiles, toaster, tr],
  );
  const uploading = uploadAction.loading;
  // Read by the paste listener, whose closure outlives the render it was
  // registered in.
  const uploadingRef = useRef(uploading);
  uploadingRef.current = uploading;

  /**
   * Start an upload, or say why not. `run()` drops a call made while one is
   * in flight, which here would lose a pasted screenshot without a word, so
   * a second batch is refused out loud instead (#E59 rule 10).
   */
  const uploadFiles = (files: File[]) => {
    if (uploadingRef.current) {
      toaster.show(tr("feedback.request.uploadBusy"), "warning");
      return;
    }
    void uploadAction.run(files);
  };

  const onFilePicked = (files: FileList | null) => {
    if (!files) return;
    uploadFiles(Array.from(files));
  };

  // Ctrl+V / Cmd+V on the page uploads any pasted image (e.g. screenshots).
  // Bound to window so the user doesn't have to focus a specific element.
  // Not bound before the context resolves: without a project id the handler
  // could only preventDefault the paste and then drop it on the floor.
  useEffect(() => {
    if (!auth.user || projectId === undefined) return;
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      const pasted: File[] = [];
      for (const item of items) {
        if (item.kind === "file") {
          const file = item.getAsFile();
          if (file) {
            // Browsers paste images as "image.png" — disambiguate so the
            // filename is unique per paste (the server enforces extension
            // whitelist; we just give it something readable).
            const ext = file.name.includes(".")
              ? file.name.slice(file.name.lastIndexOf("."))
              : ".png";
            const named = new File(
              [file],
              `pasted-${dateTime.nowMillis()}${ext}`,
              {
                type: file.type,
              },
            );
            pasted.push(named);
          }
        }
      }
      if (pasted.length > 0) {
        e.preventDefault();
        uploadFiles(pasted);
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [auth.user, attachments.length, projectId]);

  const removeAttachment = (id: string) => {
    setAttachments((prev) => prev.filter((a) => a.id !== id));
  };

  if (!auth.user) {
    // Anonymous: invite to log in. The draft was already persisted to
    // sessionStorage on mount, so it survives the round-trip through Google.
    return (
      <>
        <PageHeader />
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 p-4 pt-16">
            <Card className="border shadow">
              <CardContent className="flex flex-col gap-4">
                <h1 className="text-xl font-semibold">
                  {tr("feedback.request.loginRequiredTitle")}
                </h1>
                <p className="text-muted-foreground text-sm">
                  {tr("feedback.request.loginRequiredBody")}
                </p>
                <Button
                  onClick={() =>
                    router.push("login", {
                      query: { redirect: window.location.pathname },
                    })
                  }
                >
                  {tr("feedback.request.signIn")}
                </Button>
              </CardContent>
            </Card>
          </div>
        </div>
      </>
    );
  }

  if (contextState !== "ready") {
    // No project id, no form: rendering it anyway is the bug this branch
    // fixes — every action (paste, attach, drop, submit) funnels into a
    // `projectId === undefined` guard and dies with no feedback at all.
    return (
      <>
        <PageHeader />
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 p-4 pt-16">
            {contextState === "loading" ? (
              <div className="flex justify-center py-16">
                <Loader2 className="text-muted-foreground size-6 animate-spin" />
              </div>
            ) : (
              <Card className="border shadow">
                <CardContent className="flex flex-col gap-4">
                  <div className="flex items-center gap-3">
                    {backLink}
                    <h1 className="text-xl font-semibold">
                      {tr(
                        contextState === "closed"
                          ? "feedback.request.closedTitle"
                          : "feedback.request.unavailableTitle",
                      )}
                    </h1>
                  </div>
                  <p className="text-muted-foreground text-sm">
                    {tr(
                      contextState === "closed"
                        ? "feedback.request.closedBody"
                        : "feedback.request.unavailableBody",
                    )}
                  </p>
                </CardContent>
              </Card>
            )}
          </div>
        </div>
      </>
    );
  }

  const userLabel = displayName(auth.user, "");
  const userPicture = auth.user.picture as string | undefined;

  return (
    <>
      <PageHeader />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 p-4 pt-16">
          <div className="flex items-center gap-3">
            {backLink}
            <div className="flex flex-col gap-1">
              <h1 className="text-xl font-bold">
                {tr("feedback.request.title")}
              </h1>
              <p className="text-muted-foreground text-sm">
                {tr("feedback.request.description")}
              </p>
            </div>
          </div>

          <Card className="border py-4 shadow">
            <CardContent className="px-4">
              <div className="border-border bg-muted/30 mb-4 flex items-center justify-between gap-3 rounded-md border px-3 py-2">
                <div className="flex min-w-0 items-center gap-3">
                  <UserAvatar public fileId={userPicture} className="size-8" />
                  {/* The label leads: "Submitting as" reads before the name. */}
                  <div className="flex min-w-0 flex-col">
                    <span className="text-muted-foreground truncate text-xs">
                      {tr("feedback.request.submittingAs")}
                    </span>
                    <span className="truncate text-sm font-medium">
                      {userLabel}
                    </span>
                  </div>
                </div>

                {project && (
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="flex min-w-0 flex-col items-end text-right">
                      <span className="text-muted-foreground truncate text-xs">
                        {tr("feedback.request.forProject")}
                      </span>
                      <span className="truncate text-sm font-medium">
                        {project.title}
                      </span>
                    </div>
                    <ProjectIcon
                      fileId={project.icon}
                      title={project.title}
                      className="size-8"
                    />
                  </div>
                )}
              </div>

              <form {...form.props} className="flex flex-col gap-3">
                {/* Unified composer (#Q4957): uploaded thumbnails sit on top,
                    the borderless message box in the middle, and the `+`
                    context menu + voice toggle + Send button along the bottom.
                    Global paste (Ctrl/⌘+V) and drag-and-drop attach files
                    automatically without extra helper prose. */}
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragging(true);
                  }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragging(false);
                    onFilePicked(e.dataTransfer.files);
                  }}
                  className={`border-border bg-background dark:bg-input/20 focus-within:border-ring focus-within:ring-ring/30 flex flex-col rounded-2xl border shadow-xs transition-colors focus-within:ring-2 ${
                    dragging ? "ring-primary border-primary ring-2" : ""
                  }`}
                >
                  {(attachments.length > 0 || uploadingCount > 0) && (
                    <div
                      role="group"
                      aria-label={tr("feedback.request.attachments")}
                      data-testid="feedback-attachments-strip"
                      className="border-border flex flex-wrap items-center gap-2 border-b px-3.5 py-2.5"
                    >
                      {attachments.map((a) => {
                        const isImage = a.mimeType?.startsWith("image/");
                        const sizeLabel =
                          a.size < 1024 * 1024
                            ? `${Math.max(1, Math.round(a.size / 1024))} KB`
                            : `${Math.round((a.size / (1024 * 1024)) * 10) / 10} MB`;
                        return (
                          <div key={a.id} className="relative">
                            <Tooltip>
                              <TooltipTrigger
                                render={
                                  isImage ? (
                                    <button
                                      type="button"
                                      onClick={() => setZoomed(a.id)}
                                      aria-label={tr("attachments.zoom", {
                                        args: [a.name],
                                      })}
                                      className="border-border bg-muted/30 hover:border-foreground/30 block size-12 cursor-zoom-in overflow-hidden rounded-lg border transition-colors"
                                    />
                                  ) : (
                                    <div className="border-border bg-muted/30 flex h-12 max-w-44 items-center gap-2 rounded-lg border px-2.5 text-xs" />
                                  )
                                }
                              >
                                {isImage ? (
                                  <FileImage
                                    id={a.id}
                                    alt={a.name}
                                    className="size-full object-cover"
                                  />
                                ) : (
                                  <>
                                    <Paperclip className="text-muted-foreground size-3.5 shrink-0" />
                                    <div className="flex min-w-0 flex-col">
                                      <span className="truncate font-medium">
                                        {a.name}
                                      </span>
                                      <span className="text-muted-foreground text-[11px]">
                                        {sizeLabel}
                                      </span>
                                    </div>
                                  </>
                                )}
                              </TooltipTrigger>
                              <TooltipContent>{a.name}</TooltipContent>
                            </Tooltip>
                            <button
                              type="button"
                              onClick={() => removeAttachment(a.id)}
                              aria-label={tr("discussion.removeAttachment")}
                              className="bg-background border-border text-muted-foreground hover:bg-muted hover:text-foreground absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full border shadow-sm transition-colors"
                            >
                              <X className="size-3" />
                            </button>
                          </div>
                        );
                      })}
                      {Array.from({ length: uploadingCount }, (_, index) => (
                        <div
                          key={`uploading-${index}`}
                          data-testid="feedback-attachment-uploading"
                          className="border-border bg-muted/40 text-muted-foreground flex size-12 items-center justify-center rounded-lg border"
                        >
                          <Loader2 className="size-4 animate-spin" />
                        </div>
                      ))}
                    </div>
                  )}

                  <Textarea
                    name={form.input.message.props.name}
                    aria-label={tr("feedback.request.messageField")}
                    placeholder={tr("feedback.request.messageField")}
                    aria-invalid={messageError ? true : undefined}
                    maxLength={10_000}
                    // The reporter types at once (#Q4106): the page exists for
                    // this one field, opened on purpose from a button.
                    // oxlint-disable-next-line jsx-a11y/no-autofocus -- the page's only text field, opened to be typed in
                    autoFocus
                    value={String(message ?? "")}
                    onChange={(event) => setMessage(event.target.value)}
                    onBlur={() => form.blur(form.input.message.path)}
                    // Cmd+Enter on macOS, Ctrl+Enter elsewhere, submits (#Q4453).
                    onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) =>
                      FeedbackSubmitShortcut.onKeyDown(
                        event,
                        submitting || uploading,
                      )
                    }
                    className="min-h-24 resize-none rounded-none border-0 bg-transparent px-3.5 pt-3 pb-2 text-base shadow-none focus-visible:ring-0 md:text-sm dark:bg-transparent"
                  />

                  {dictation.listening && (
                    <div
                      role="status"
                      aria-live="polite"
                      data-testid="feedback-dictation-status"
                      className="text-muted-foreground mx-3.5 mb-1 flex items-center gap-2 text-xs italic"
                    >
                      <span
                        className="bg-danger size-1.5 shrink-0 animate-pulse rounded-full"
                        aria-hidden="true"
                      />
                      <span className="truncate">
                        {dictation.interim ||
                          tr("feedback.request.dictationListening")}
                      </span>
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-2 px-2.5 pt-1 pb-2.5">
                    <div>
                      <input
                        ref={inputRef}
                        type="file"
                        multiple
                        className="hidden"
                        disabled={uploading}
                        onChange={(e) => onFilePicked(e.target.files)}
                      />
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          render={
                            <Button
                              type="button"
                              variant="minimal"
                              size="icon-sm"
                              className="text-muted-foreground hover:text-foreground rounded-full"
                              disabled={uploading}
                              aria-label={tr("feedback.request.addContext")}
                              data-testid="feedback-add-context"
                            />
                          }
                        >
                          <Plus className="size-4" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent
                          align="start"
                          side="top"
                          className="min-w-44"
                        >
                          <DropdownMenuGroup>
                            <DropdownMenuLabel>
                              {tr("feedback.request.addContext")}
                            </DropdownMenuLabel>
                            <DropdownMenuItem
                              disabled={
                                attachments.length >= maxFiles || uploading
                              }
                              onClick={() => inputRef.current?.click()}
                              data-testid="feedback-add-files"
                            >
                              <Paperclip className="size-4" />
                              <span className="flex-1">
                                {tr("feedback.request.addFiles")}
                              </span>
                              {attachments.length > 0 && (
                                <span className="text-muted-foreground text-xs">
                                  {attachments.length}/{maxFiles}
                                </span>
                              )}
                            </DropdownMenuItem>
                          </DropdownMenuGroup>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {dictation.supported && (
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <Button
                                type="button"
                                variant={
                                  dictation.listening ? "solid" : "minimal"
                                }
                                intent={
                                  dictation.listening ? "danger" : undefined
                                }
                                size="icon-sm"
                                className={
                                  dictation.listening
                                    ? "rounded-full"
                                    : "text-muted-foreground hover:text-foreground rounded-full"
                                }
                                disabled={submitting}
                                aria-pressed={dictation.listening}
                                aria-label={tr(
                                  dictation.listening
                                    ? "feedback.request.stopDictation"
                                    : "feedback.request.dictate",
                                )}
                                data-testid="feedback-dictate-button"
                                onClick={dictation.toggle}
                              />
                            }
                          >
                            {dictation.listening ? (
                              <span
                                className="flex items-center gap-[3px]"
                                aria-hidden="true"
                              >
                                <span className="h-2 w-[2.5px] animate-pulse rounded-full bg-current" />
                                <span className="h-3 w-[2.5px] animate-pulse rounded-full bg-current [animation-delay:150ms]" />
                                <span className="h-2 w-[2.5px] animate-pulse rounded-full bg-current [animation-delay:300ms]" />
                              </span>
                            ) : (
                              <Mic className="size-4" />
                            )}
                          </TooltipTrigger>
                          <TooltipContent>
                            {tr(
                              dictation.listening
                                ? "feedback.request.stopDictation"
                                : "feedback.request.dictate",
                            )}
                          </TooltipContent>
                        </Tooltip>
                      )}

                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <Button
                              type="submit"
                              size="icon-sm"
                              className="rounded-full"
                              disabled={uploading}
                              loading={submitting}
                              aria-label={tr("feedback.request.submit")}
                              data-testid="feedback-submit-button"
                            />
                          }
                        >
                          <ArrowRight className="size-4 rtl:-scale-x-100" />
                        </TooltipTrigger>
                        <TooltipContent>
                          {tr("feedback.request.submit")}
                        </TooltipContent>
                      </Tooltip>
                    </div>
                  </div>
                </div>

                {messageError && (
                  <p role="alert" className="text-danger-text text-xs">
                    {messageError.message}
                  </p>
                )}

                {/*
                  No Cancel button (#174). The link sits quietly below the
                  composer so leaving never competes with Send (#175).
                  A plain anchor, not the router's `Link`: inside the popup a
                  client-side navigation would replace this document — losing
                  the form — and a full page load would trap the whole app in
                  a 540×790 chrome-less window. `target="_blank"` opens it in
                  the parent browser, which is right in a normal tab too.
                */}
                <div className="flex items-center justify-start px-1">
                  <TextLink
                    href="/?account=feedback"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs"
                  >
                    {tr("feedback.request.myFeedbackLink")}
                  </TextLink>
                </div>
              </form>
            </CardContent>
          </Card>
        </div>
      </div>
      <AttachmentLightbox
        items={attachments
          .filter((a) => a.mimeType?.startsWith("image/"))
          .map((a) => ({ fileId: a.id, name: a.name, mimeType: a.mimeType }))}
        openId={zoomed}
        onOpenChange={(open) => {
          if (!open) setZoomed(null);
        }}
      />
    </>
  );
};

export default ProjectFeedbackRequest;

/**
 * `useSyncExternalStore`'s three functions for "was this page opened as the
 * sigil feedback popup". A window's name never changes under it, so there
 * is nothing to subscribe to.
 */
const ProjectFeedbackRequestPopup = {
  subscribe: () => () => {},
  read: () => window.name === "lore-feedback",
  server: () => false,
};
