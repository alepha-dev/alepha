import { fireEvent, render, waitFor, within } from "@testing-library/react";
import { Alepha, z } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { useForm } from "alepha/react/form";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks, expectAccessible } from "alepha/testing/react";
import { type ComponentType, useState } from "react";
import { createPortal } from "react-dom";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { TooltipProvider } from "../../core/Tooltip.tsx";
import { type AiChatActivity, AiChat, type AiChatProps } from "../AiChat.tsx";
import type { AiChatConfirmCardProps } from "../AiChatConfirmCard.tsx";
import { AiChatDockSlot } from "../AiChatDockSlot.tsx";
import { useAiContext } from "../useAiContext.ts";

const conversationId = "00000000-0000-4000-8000-000000000041";

/**
 * Stands in for `alepha/api/ai`: each `chat` / `resume` call replays the next
 * queued event list as a stream, and every call is recorded.
 */
class Links extends LinkProvider {
  public calls: Array<{ name: string; input: any }> = [];
  public streams: Array<Array<Record<string, unknown>>> = [];
  public conversations: Array<Record<string, unknown>> = [];
  public detail: Record<string, unknown> | undefined;

  override client(): any {
    return new Proxy(
      {},
      {
        get: (_target, name: string) => {
          const action: any = async (input: any) => {
            this.calls.push({ name, input });
            if (name === "chat" || name === "resume") {
              const events = this.streams.shift() ?? [];
              return (async function* () {
                for (const event of events) {
                  // A `wait` holds the stream, so a spec sees a call running.
                  if (event.wait instanceof Promise) {
                    await event.wait;
                    continue;
                  }
                  yield event;
                }
              })();
            }
            if (name === "listConversations") {
              return this.conversations;
            }
            if (name === "getConversation") {
              return this.detail;
            }
            return undefined;
          };
          action.can = () => true;
          return action;
        },
      },
    );
  }

  public bodies(name: string) {
    return this.calls.filter((c) => c.name === name).map((c) => c.input.body);
  }
}

const invoiceFormSchema = z.object({
  amount: z.number().optional(),
  note: z.text().optional(),
});

interface InvoicePageProps {
  onForm: (form: any) => void;
}

/**
 * A page that declares its context and offers its form to `fillForm`.
 */
const InvoicePage = (props: InvoicePageProps) => {
  const form = useForm({ schema: invoiceFormSchema, handler: () => {} });
  props.onForm(form);
  useAiContext({ page: "invoice", data: { id: 7 }, form });
  return null;
};

/**
 * A layout with a dock column and the app's own open button, the state
 * `AiChat` reports its minimize through.
 */
const DockLayout = (props: Partial<AiChatProps>) => {
  const [open, setOpen] = useState(true);
  return (
    <div data-testid="layout" style={{ display: "flex" }}>
      <main>
        <button type="button" onClick={() => setOpen(true)}>
          Ask
        </button>
        <span data-testid="open-state">{String(open)}</span>
      </main>
      <AiChatDockSlot />
      <AiChat {...props} mode="dock" open={open} onOpenChange={setOpen} />
    </div>
  );
};

/**
 * The same, floating over the page's corner instead (#Q4269): no slot.
 */
const FloatLayout = (props: Partial<AiChatProps>) => {
  const [open, setOpen] = useState(true);
  const [clicks, setClicks] = useState(0);
  return (
    <div data-testid="layout">
      <main>
        <button type="button" onClick={() => setOpen(true)}>
          Ask
        </button>
        <button type="button" onClick={() => setClicks((n) => n + 1)}>
          Page action
        </button>
        <span data-testid="open-state">{String(open)}</span>
        <span data-testid="page-clicks">{clicks}</span>
      </main>
      <AiChat {...props} mode="floating" open={open} onOpenChange={setOpen} />
    </div>
  );
};

/**
 * The floating card with a picker of who answers, as an app's header offers
 * (#Q4844): a new persona is a new conversation, in the same card.
 */
const PersonaFloatLayout = (props: Partial<AiChatProps>) => {
  const [persona, setPersona] = useState<string | undefined>(undefined);
  return (
    <>
      <button type="button" onClick={() => setPersona("agent-2")}>
        Switch persona
      </button>
      <FloatLayout {...props} persona={persona} />
    </>
  );
};

describe("AiChat", () => {
  let alepha: Alepha | undefined;

  // What a reply says is read as soon as it lands: how it flows in has specs
  // of its own (`AiChatPanelReveal`).
  const matchMedia = window.matchMedia;
  const still = ((query: string) => ({
    matches: query.includes("reduce"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  beforeAll(() => {
    setupJsdomMocks();
  });
  beforeEach(() => {
    window.matchMedia = still;
  });
  afterAll(() => {
    window.matchMedia = matchMedia;
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (
    setup: (links: Links) => void = () => {},
    chatProps: Partial<AiChatProps> = {},
    Layout?: ComponentType<Partial<AiChatProps>>,
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with({ provide: LinkProvider, use: Links })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    class Pages {
      invoices = $page({
        name: "invoices",
        path: "/invoices",
        component: () => "invoices",
      });
    }
    alepha.with(Pages);
    const links = alepha.inject(Links);
    setup(links);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    let form: any;
    const view = render(
      <AlephaContext.Provider value={alepha}>
        <InvoicePage onForm={(f) => (form = f)} />
        {Layout ? (
          <Layout {...chatProps} />
        ) : (
          <AiChat open onOpenChange={() => {}} {...chatProps} />
        )}
      </AlephaContext.Provider>,
    );
    const say = async (text: string) => {
      const box = await waitFor(() => {
        const found = document.querySelector(
          "[data-testid='ai-chat'] textarea",
        );
        expect(found).toBeTruthy();
        return found as HTMLTextAreaElement;
      });
      fireEvent.change(box, { target: { value: text } });
      fireEvent.click(view.getByRole("button", { name: "Send" }));
    };
    return { links, view, say, form: () => form };
  };

  it("streams the reply as markdown and sends the route and the page context", async () => {
    const { links, view, say } = await mount((l) => {
      l.streams.push([
        { type: "conversation", conversationId },
        { type: "text", text: "Invoice **7** " },
        { type: "text", text: "is late." },
        { type: "end", reason: "stop" },
      ]);
    });

    await say("why late?");

    await waitFor(() =>
      expect(view.getByTestId("ai-chat-assistant").textContent).toBe(
        "Invoice 7 is late.",
      ),
    );
    expect(view.getByTestId("ai-chat-user").textContent).toBe("why late?");
    // axe: the chat drawer with a streamed reply (#Q3338).
    await expectAccessible();
    expect(links.bodies("chat")).toEqual([
      {
        conversationId: undefined,
        message: "why late?",
        assistant: undefined,
        context: { route: "/", page: "invoice", data: { id: 7 } },
      },
    ]);
  });

  it("says when a reply was cut at the length limit, and continues on request", async () => {
    const { links, view, say } = await mount((l) => {
      l.streams.push([
        { type: "conversation", conversationId },
        { type: "text", text: "Folio 1, folio 2, **" },
        { type: "end", reason: "length" },
      ]);
      l.streams.push([
        { type: "text", text: "folio 3." },
        { type: "end", reason: "stop" },
      ]);
    });

    await say("list the folios");

    const notice = await waitFor(() => view.getByTestId("ai-chat-cut"));
    expect(notice.textContent).toContain("This answer was cut short");
    // The cut text stays, and the notice belongs to that reply.
    const cut = view.getByTestId("ai-chat-assistant");
    expect(cut.textContent).toContain("Folio 1, folio 2,");
    expect(cut.contains(notice)).toBe(true);

    fireEvent.click(within(notice).getByRole("button", { name: "Continue" }));

    await waitFor(() =>
      expect(view.getAllByTestId("ai-chat-assistant").at(-1)?.textContent).toBe(
        "folio 3.",
      ),
    );
    expect(links.bodies("chat").map((body: any) => body.message)).toEqual([
      "list the folios",
      "Continue",
    ]);
    // The older reply keeps its notice and loses its button: continuing now
    // would no longer mean that answer. A finished reply carries none.
    const notices = view.getAllByTestId("ai-chat-cut");
    expect(notices).toHaveLength(1);
    expect(within(notices[0]!).queryByRole("button")).toBeNull();
  });

  it("marks a turn cut before any text, so an empty reply is not silence", async () => {
    const { view, say } = await mount((l) => {
      l.streams.push([
        { type: "conversation", conversationId },
        { type: "end", reason: "length" },
      ]);
    });

    await say("list everything");

    await waitFor(() => expect(view.getByTestId("ai-chat-cut")).toBeTruthy());
  });

  it("keeps what was typed when the drawer re-renders before Send", async () => {
    const { links, view } = await mount((l) => {
      l.streams.push([
        { type: "conversation", conversationId },
        { type: "text", text: "Done." },
        { type: "end", reason: "stop" },
      ]);
    });
    const box = await waitFor(() => {
      const found = document.querySelector("[data-testid='ai-chat'] textarea");
      expect(found).toBeTruthy();
      return found as HTMLTextAreaElement;
    });

    fireEvent.change(box, { target: { value: "add a note" } });
    // Any re-render of the drawer, here a new prop: the history fetch
    // settling did it in the AI example's e2e, between the fill and Send.
    view.rerender(
      <AlephaContext.Provider value={alepha!}>
        <InvoicePage onForm={() => {}} />
        <AiChat open onOpenChange={() => {}} title="Assistant" />
      </AlephaContext.Provider>,
    );
    fireEvent.click(view.getByRole("button", { name: "Send" }));

    await waitFor(() =>
      expect(links.bodies("chat").map((body) => body.message)).toEqual([
        "add a note",
      ]),
    );
  });

  it("sends its scope with a new turn and lists only that scope's conversations with its persona", async () => {
    const { links, view, say } = await mount(
      (l) => {
        l.streams.push([
          { type: "conversation", conversationId },
          { type: "text", text: "Hi." },
          { type: "end", reason: "stop" },
        ]);
      },
      { scope: "7", persona: "agent-1" },
    );

    await say("hello");
    await view.findByText("Hi.");
    expect(links.bodies("chat")[0]).toMatchObject({
      scope: "7",
      persona: "agent-1",
    });

    fireEvent.click(view.getByRole("button", { name: "History" }));
    await waitFor(() =>
      expect(
        links.calls.filter((c) => c.name === "listConversations").length,
      ).toBeGreaterThan(0),
    );
    const lists = links.calls.filter((c) => c.name === "listConversations");
    expect(lists.at(-1)?.input).toEqual({
      query: { scope: "7", persona: "agent-1" },
    });
  });

  it("lists the conversations with no persona in its scope when it has none", async () => {
    const { links, view } = await mount(() => {}, { scope: "7" });
    fireEvent.click(view.getByRole("button", { name: "History" }));
    await waitFor(() =>
      expect(
        links.calls.filter((c) => c.name === "listConversations").length,
      ).toBeGreaterThan(0),
    );
    const lists = links.calls.filter((c) => c.name === "listConversations");
    expect(lists.at(-1)?.input).toEqual({
      query: { scope: "7", noPersona: true },
    });
  });

  it("continues the conversation it is in and keeps the history", async () => {
    const { links, view, say } = await mount((l) => {
      l.conversations = [
        {
          id: conversationId,
          createdAt: "2026-10-25T10:00:00.000Z",
          updatedAt: "2026-10-25T10:00:00.000Z",
          title: "Earlier question",
        },
      ];
      l.detail = {
        conversation: l.conversations[0],
        messages: [
          {
            id: "m1",
            createdAt: "2026-10-25T10:00:00.000Z",
            role: "user",
            content: "Earlier question",
          },
          {
            id: "m2",
            createdAt: "2026-10-25T10:00:01.000Z",
            role: "assistant",
            content: "Earlier answer",
          },
        ],
      };
      l.streams.push([
        { type: "conversation", conversationId },
        { type: "text", text: "Again." },
        { type: "end", reason: "stop" },
      ]);
    });

    fireEvent.click(view.getByRole("button", { name: "History" }));
    fireEvent.click(
      await view.findByRole("button", { name: /Earlier question/ }),
    );
    await view.findByText("Earlier answer");

    await say("and now?");
    await view.findByText("Again.");
    expect(links.bodies("chat")[0].conversationId).toBe(conversationId);
    expect(
      view.getAllByTestId("ai-chat-user").map((it) => it.textContent),
    ).toEqual(["Earlier question", "and now?"]);
  });

  it("asks before a mutation, then approves by call id only", async () => {
    const { links, view, say } = await mount((l) => {
      l.streams.push([
        { type: "conversation", conversationId },
        {
          type: "confirm",
          callId: "c1",
          name: "createInvoice",
          input: { body: { amount: 120 } },
        },
        { type: "end", reason: "paused" },
      ]);
      l.streams.push([
        { type: "conversation", conversationId },
        {
          type: "tool_result",
          callId: "c1",
          name: "createInvoice",
          isError: false,
        },
        { type: "text", text: "Created." },
        { type: "end", reason: "stop" },
      ]);
    });

    await say("bill 120");
    const card = await view.findByTestId("ai-chat-confirm");
    expect(card.textContent).toContain("Run createInvoice?");
    // The generic card lists the fields, the input parts flattened away.
    const fields = view.getByTestId("ai-chat-confirm-fields");
    expect(fields.textContent).toContain("amount");
    expect(fields.textContent).toContain("120");
    expect(fields.textContent).not.toContain("body");
    // A long input scrolls inside the card, and the answers stay outside the
    // scroll, always on screen.
    const body = view.getByTestId("ai-chat-confirm-body");
    expect(body.className).toContain("max-h-80");
    expect(body.className).toContain("overflow-y-auto");
    expect(body.contains(view.getByRole("button", { name: "Approve" }))).toBe(
      false,
    );

    fireEvent.click(view.getByRole("button", { name: "Approve" }));
    await view.findByText("Created.");
    expect(links.calls.filter((c) => c.name === "resume")).toEqual([
      {
        name: "resume",
        input: {
          params: { id: conversationId },
          body: {
            callId: "c1",
            decision: "approve",
            // The page context rides on the resume, for the server's `allow`.
            context: expect.objectContaining({ route: "/" }),
          },
        },
      },
    ]);
    expect(view.queryByTestId("ai-chat-confirm")).toBeNull();
  });

  it("tells onToolsRan which tools succeeded once the stream ends", async () => {
    const ran: string[][] = [];
    const { view, say } = await mount(
      (l) => {
        l.streams.push([
          { type: "conversation", conversationId },
          {
            type: "confirm",
            callId: "c4",
            name: "createInvoice",
            input: { body: { amount: 5 } },
          },
          { type: "end", reason: "paused" },
        ]);
        l.streams.push([
          {
            type: "tool_result",
            callId: "c4",
            name: "createInvoice",
            isError: false,
          },
          {
            type: "tool_result",
            callId: "c5",
            name: "listInvoices",
            isError: true,
          },
          { type: "text", text: "Billed." },
          { type: "end", reason: "stop" },
        ]);
      },
      { onToolsRan: (names) => ran.push(names) },
    );
    await say("bill 5");
    fireEvent.click(await view.findByRole("button", { name: "Approve" }));
    await view.findByText("Billed.");
    // The failed one is left out: only a success changed anything.
    expect(ran).toEqual([["createInvoice"]]);
  });

  it("denies a mutation by call id only", async () => {
    const { links, view, say } = await mount((l) => {
      l.streams.push([
        { type: "conversation", conversationId },
        { type: "confirm", callId: "c2", name: "deleteAll", input: {} },
        { type: "end", reason: "paused" },
      ]);
      l.streams.push([
        {
          type: "tool_result",
          callId: "c2",
          name: "deleteAll",
          isError: true,
        },
        { type: "text", text: "Not done." },
        { type: "end", reason: "stop" },
      ]);
    });
    await say("delete everything");
    fireEvent.click(await view.findByRole("button", { name: "Deny" }));
    await view.findByText("Not done.");
    expect(links.bodies("resume")).toEqual([
      {
        callId: "c2",
        decision: "deny",
        context: expect.objectContaining({ route: "/" }),
      },
    ]);
    // A denial reads as cancelled, not as a failure.
    expect(view.getByTestId("ai-chat-tool-trace-line").textContent).toBe(
      "deleteAll cancelled",
    );
  });

  it("fills the offered form without submitting, then resumes with what it filled", async () => {
    const { links, view, say, form } = await mount((l) => {
      l.streams.push([
        { type: "conversation", conversationId },
        {
          type: "client_tool",
          callId: "f1",
          name: "fillForm",
          input: { values: { amount: 42, note: "late fee", password: "x" } },
        },
        { type: "end", reason: "paused" },
      ]);
      l.streams.push([
        { type: "text", text: "Filled, please review." },
        { type: "end", reason: "stop" },
      ]);
    });

    await say("fill it");
    await view.findByText("Filled, please review.");

    expect(form().currentValues).toMatchObject({
      amount: 42,
      note: "late fee",
    });
    expect(links.bodies("resume")).toEqual([
      {
        callId: "f1",
        result: {
          ok: true,
          filled: ["amount", "note"],
          ignored: ["password"],
          submitted: false,
        },
        context: expect.objectContaining({ route: "/" }),
      },
    ]);
  });

  it("navigates by page name through the typed router, and reports an unknown page", async () => {
    const { links, view, say } = await mount((l) => {
      l.streams.push([
        { type: "conversation", conversationId },
        {
          type: "client_tool",
          callId: "n1",
          name: "navigate",
          input: { page: "nowhere" },
        },
        { type: "end", reason: "paused" },
      ]);
      l.streams.push([
        { type: "text", text: "That page does not exist." },
        { type: "end", reason: "stop" },
      ]);
    });

    await say("go");
    await view.findByText("That page does not exist.");
    const [body] = links.bodies("resume");
    expect(body.callId).toBe("n1");
    expect(body.result.ok).toBe(false);
  });

  it("shows a refusal before the stream as an error", async () => {
    const { view, say } = await mount((l) => {
      l.client = () =>
        new Proxy(
          {},
          {
            get: (_t, name: string) => {
              const action: any = async () => {
                if (name === "chat") {
                  throw new Error("AI budget reached: 120 of 100 tokens");
                }
                return [];
              };
              action.can = () => true;
              return action;
            },
          },
        );
    });
    await say("hi");
    expect((await view.findByTestId("ai-chat-error")).textContent).toContain(
      "AI budget reached",
    );
  });
  it("renders an app's own confirmation card for a tool, with the same callbacks", async () => {
    const BookingCard = (props: AiChatConfirmCardProps) => (
      <div data-testid="booking-card">
        Court {String((props.pending.input.body as any)?.court)}
        <button type="button" onClick={() => props.onApprove()}>
          Book it
        </button>
      </div>
    );
    const { links, view, say } = await mount(
      (l) => {
        l.streams.push([
          { type: "conversation", conversationId },
          {
            type: "confirm",
            callId: "c3",
            name: "createBooking",
            input: { body: { court: 4 } },
          },
          { type: "end", reason: "paused" },
        ]);
        l.streams.push([
          { type: "text", text: "Booked." },
          { type: "end", reason: "stop" },
        ]);
      },
      { confirmCards: { createBooking: BookingCard } },
    );
    await say("book court 4");
    const card = await view.findByTestId("booking-card");
    expect(card.textContent).toContain("Court 4");
    expect(view.queryByTestId("ai-chat-confirm")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Book it" }));
    await view.findByText("Booked.");
    expect(links.bodies("resume")).toEqual([
      {
        callId: "c3",
        decision: "approve",
        context: expect.objectContaining({ route: "/" }),
      },
    ]);
  });

  it("renders the app's fallback card for a tool with no card of its own", async () => {
    const AnyCard = (props: AiChatConfirmCardProps) => (
      <div data-testid="any-card">Runs {props.pending.name}</div>
    );
    const BookingCard = () => <div data-testid="booking-card" />;
    const { view, say } = await mount(
      (l) => {
        l.streams.push([
          { type: "conversation", conversationId },
          {
            type: "confirm",
            callId: "c4",
            name: "cancelBooking",
            input: { body: { court: 4 } },
          },
          { type: "end", reason: "paused" },
        ]);
      },
      {
        confirmCards: { createBooking: BookingCard },
        confirmCard: AnyCard,
      },
    );
    await say("cancel court 4");
    const card = await view.findByTestId("any-card");
    expect(card.textContent).toBe("Runs cancelBooking");
    expect(view.queryByTestId("ai-chat-confirm")).toBeNull();
    expect(view.queryByTestId("booking-card")).toBeNull();
  });

  it("renders the reply's links through renderLink", async () => {
    const { view, say } = await mount(
      (l) => {
        l.streams.push([
          { type: "conversation", conversationId },
          {
            type: "text",
            text: "See [the planning](/admin/planning) or [nowhere](/admin/nope).",
          },
          { type: "end", reason: "stop" },
        ]);
      },
      {
        renderLink: ({ href, children }) =>
          href === "/admin/planning" ? (
            <a data-testid="known-link" href={href}>
              {children}
            </a>
          ) : (
            children
          ),
      },
    );
    await say("where?");
    const link = await view.findByTestId("known-link");
    expect(link.textContent).toBe("the planning");
    expect(view.getByText(/nowhere/).closest("a")).toBeNull();
  });

  it("renders the reply through renderContent, in place of the markdown", async () => {
    const { view, say } = await mount(
      (l) => {
        l.streams.push([
          { type: "conversation", conversationId },
          { type: "text", text: "See [[#Q12]]." },
          { type: "end", reason: "stop" },
        ]);
      },
      {
        renderContent: (content) => (
          <span data-testid="custom-reply">{content.toUpperCase()}</span>
        ),
      },
    );
    await say("which?");
    const reply = await view.findByTestId("custom-reply");
    expect(reply.textContent).toBe("SEE [[#Q12]].");
  });

  it("folds a run to its one line, and opens on each step once, a write as what it wrote through renderContent", async () => {
    const { view, say } = await mount(
      (l) => {
        l.streams.push([
          { type: "conversation", conversationId },
          { type: "tool_call", callId: "t1", name: "fileNote", input: {} },
          {
            type: "tool_result",
            callId: "t1",
            name: "fileNote",
            summary: "#N4",
          },
          { type: "tool_call", callId: "t2", name: "findNotes", input: {} },
          { type: "tool_result", callId: "t2", name: "findNotes" },
          { type: "text", text: "Filed." },
          { type: "end", reason: "stop" },
        ]);
      },
      {
        toolLabel: (name, state) =>
          name === "fileNote" && state === "done" ? "Filed a note" : undefined,
        renderContent: (content) => (
          <a data-testid="custom-ref" href="/notes/4">
            {content}
          </a>
        ),
      },
    );
    await say("file it");
    await view.findByText("Filed.");
    // Folded: the trace is its one line, nothing under it.
    expect(view.queryByTestId("ai-chat-tool-trace-steps")).toBeNull();
    expect(view.queryAllByTestId("ai-chat-tool-done-line")).toHaveLength(0);

    fireEvent.click(view.getByTestId("ai-chat-tool-trace-line"));
    const steps = view.getAllByTestId("ai-chat-tool");
    expect(steps).toHaveLength(2);
    // The write that said what it wrote shows that, in place of its name.
    const lines = view.getAllByTestId("ai-chat-tool-done-line");
    expect(lines).toHaveLength(1);
    expect(lines[0]!.textContent).toBe("Filed a note#N4");
    expect(lines[0]!.querySelector("a")?.getAttribute("href")).toBe("/notes/4");
    expect(steps[0]!.textContent).toBe("Filed a note#N4");
    expect(steps[0]!.querySelector("code")).toBeNull();
    // A read keeps its label and its tool name.
    expect(steps[1]!.querySelector("code")?.textContent).toBe("findNotes");
  });

  it("starts from a suggestion, names tool steps through toolLabel, and sends on Enter", async () => {
    const { links, view } = await mount(
      (l) => {
        l.streams.push([
          { type: "conversation", conversationId },
          { type: "tool_call", callId: "t1", name: "findNotes", input: {} },
          { type: "tool_result", callId: "t1", name: "findNotes" },
          { type: "text", text: "Two notes." },
          { type: "end", reason: "stop" },
        ]);
        l.streams.push([
          { type: "text", text: "Done." },
          { type: "end", reason: "stop" },
        ]);
      },
      {
        suggestions: [{ label: "My notes", prompt: "list my notes" }],
        toolLabel: (name, state) =>
          name === "findNotes" && state === "done"
            ? "Searched notes"
            : undefined,
      },
    );

    fireEvent.click(await view.findByRole("button", { name: "My notes" }));
    await view.findByText("Two notes.");
    expect(links.bodies("chat")[0].message).toBe("list my notes");
    expect(view.getByTestId("ai-chat-tool-trace-line").textContent).toBe(
      "Searched notes",
    );
    expect(view.queryByTestId("ai-chat-empty")).toBeNull();

    const box = document.querySelector(
      "[data-testid='ai-chat'] textarea",
    ) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "thanks" } });
    // Shift+Enter is a new line, not a send.
    fireEvent.keyDown(box, { key: "Enter", shiftKey: true });
    expect(links.bodies("chat")).toHaveLength(1);
    fireEvent.keyDown(box, { key: "Enter" });
    await view.findByText("Done.");
    expect(links.bodies("chat")[1].message).toBe("thanks");
    expect(box.value).toBe("");
  });

  it("folds a run of tool calls into one line that opens on every step, and names the call in flight beside it", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { view, say } = await mount(
      (l) => {
        l.streams.push([
          { type: "conversation", conversationId },
          ...["s1", "s2", "s3", "s4"].flatMap((callId) => [
            { type: "tool_call", callId, name: "search", input: {} },
            { type: "tool_result", callId, name: "search" },
          ]),
          { type: "tool_call", callId: "q1", name: "quest_get", input: {} },
          { wait: held },
          { type: "tool_result", callId: "q1", name: "quest_get" },
          { type: "text", text: "Found it." },
          { type: "end", reason: "stop" },
        ]);
      },
      {
        toolLabel: (name, state) =>
          name === "search"
            ? "Searched the project"
            : state === "running"
              ? "Reading a quest"
              : "Read a quest",
        toolSummary: (tools) =>
          `Searched ${tools.filter((t) => t.name === "search").length} times, read a quest`,
      },
    );
    await say("find it");

    // In flight: one line, the calls that ended, then the running call.
    await waitFor(() =>
      expect(view.getByTestId("ai-chat-tool-trace-activity").textContent).toBe(
        "·Reading a quest",
      ),
    );
    expect(view.getByTestId("ai-chat-tool-trace-line").textContent).toBe(
      "Searched 4 times, read a quest",
    );
    expect(view.getAllByTestId("ai-chat-tool-trace")).toHaveLength(1);
    expect(view.queryAllByTestId("ai-chat-tool")).toHaveLength(0);

    release();
    await view.findByText("Found it.");
    expect(view.getAllByTestId("ai-chat-tool-trace")).toHaveLength(1);
    const line = view.getByTestId("ai-chat-tool-trace-line");
    expect(line.textContent).toBe("Searched 4 times, read a quest");

    fireEvent.click(line);
    const steps = view.getAllByTestId("ai-chat-tool");
    expect(steps.map((step) => step.textContent)).toEqual([
      "Searched the projectsearch",
      "Searched the projectsearch",
      "Searched the projectsearch",
      "Searched the projectsearch",
      "Read a questquest_get",
    ]);
  });

  it("keeps one trace row for the whole turn as each call starts and ends, saying Thinking… inside it between calls", async () => {
    let releaseFirst = () => {};
    let releaseGap = () => {};
    let releaseSecond = () => {};
    const first = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const gap = new Promise<void>((resolve) => {
      releaseGap = resolve;
    });
    const second = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    const { view, say } = await mount(
      (l) => {
        l.streams.push([
          { type: "conversation", conversationId },
          { type: "tool_call", callId: "w1", name: "web_fetch", input: {} },
          { wait: first },
          { type: "tool_result", callId: "w1", name: "web_fetch" },
          { wait: gap },
          { type: "tool_call", callId: "q1", name: "quest_get", input: {} },
          { wait: second },
          { type: "tool_result", callId: "q1", name: "quest_get" },
          { type: "text", text: "All read." },
          { type: "end", reason: "stop" },
        ]);
      },
      {
        toolLabel: (name, state) =>
          name === "web_fetch"
            ? state === "running"
              ? "Reading a web page"
              : "Read a web page"
            : state === "running"
              ? "Reading a quest"
              : "Read a quest",
      },
    );
    await say("read both");
    const trace = () => view.getAllByTestId("ai-chat-tool-trace");
    const activity = () =>
      view.getByTestId("ai-chat-tool-trace-activity").textContent;

    // The first call starts: the trace names it, with no line before it.
    await waitFor(() => expect(activity()).toBe("Reading a web page"));
    expect(trace()).toHaveLength(1);
    expect(view.queryByTestId("ai-chat-tool-trace-line")).toBeNull();
    expect(view.queryByTestId("ai-chat-thinking")).toBeNull();
    const row = trace()[0];

    // It ends: the same row sums it and says Thinking…, no row added.
    releaseFirst();
    await waitFor(() => expect(activity()).toBe("·Thinking…"));
    expect(trace()[0]).toBe(row);
    expect(trace()).toHaveLength(1);
    expect(view.getByTestId("ai-chat-tool-trace-line").textContent).toBe(
      "Read a web page",
    );
    expect(view.queryByTestId("ai-chat-thinking")).toBeNull();

    // The next call starts: still that row, naming the new call.
    releaseGap();
    await waitFor(() => expect(activity()).toBe("·Reading a quest"));
    expect(trace()[0]).toBe(row);
    expect(trace()).toHaveLength(1);
    expect(view.queryByTestId("ai-chat-thinking")).toBeNull();

    // The turn ends: the row is the run's summary alone.
    releaseSecond();
    await view.findByText("All read.");
    expect(trace()[0]).toBe(row);
    expect(trace()).toHaveLength(1);
    expect(view.queryByTestId("ai-chat-tool-trace-activity")).toBeNull();
    expect(view.getByTestId("ai-chat-tool-trace-line").textContent).toBe(
      "Used 2 tools",
    );
  });

  it("draws the app's busy indicator in place of Thinking… while the turn waits, and drops it once text arrives", async () => {
    let release = () => {};
    const started = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { view, say } = await mount(
      (l) => {
        l.streams.push([
          { type: "conversation", conversationId },
          { wait: started },
          { type: "text", text: "Started." },
          { type: "end", reason: "stop" },
        ]);
      },
      { busyIndicator: <p data-testid="waiting-card">Waiting for a slot</p> },
    );
    await say("go");

    await view.findByTestId("waiting-card");
    expect(view.queryByTestId("ai-chat-thinking")).toBeNull();

    release();
    await view.findByText("Started.");
    expect(view.queryByTestId("waiting-card")).toBeNull();
  });

  it("draws the app's spinner beside Thinking… (#Q5905)", async () => {
    let release = () => {};
    const started = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { view, say } = await mount(
      (l) => {
        l.streams.push([
          { type: "conversation", conversationId },
          { wait: started },
          { type: "text", text: "Started." },
          { type: "end", reason: "stop" },
        ]);
      },
      { spinner: <i data-testid="own-spinner" /> },
    );
    await say("go");

    const thinking = await view.findByTestId("ai-chat-thinking");
    expect(thinking.querySelector("[data-testid=own-spinner]")).toBeTruthy();
    expect(thinking.querySelector("[data-slot=spinner]")).toBeNull();

    release();
    await view.findByText("Started.");
    expect(view.queryByTestId("own-spinner")).toBeNull();
  });

  it("says how many tools ran when the app gives no summary", async () => {
    const { view, say } = await mount((l) => {
      l.streams.push([
        { type: "conversation", conversationId },
        { type: "tool_call", callId: "a", name: "findNotes", input: {} },
        { type: "tool_result", callId: "a", name: "findNotes" },
        { type: "tool_call", callId: "b", name: "readNote", input: {} },
        { type: "tool_result", callId: "b", name: "readNote", isError: true },
        { type: "text", text: "Partly." },
        { type: "end", reason: "stop" },
      ]);
    });
    await say("notes");
    await view.findByText("Partly.");
    expect(view.getByTestId("ai-chat-tool-trace-line").textContent).toBe(
      "Used 2 tools, 1 failed",
    );
  });

  it("renders the app's own composer through renderComposer, sending through the same callback", async () => {
    const { view } = await mount(
      (l) => {
        l.streams.push([
          { type: "conversation", conversationId },
          { type: "text", text: "Done." },
          { type: "end", reason: "stop" },
        ]);
      },
      {
        placeholder: "Ask away",
        renderComposer: (composer) => (
          <button
            type="button"
            data-testid="own-composer"
            data-placeholder={composer.placeholder}
            onClick={() => composer.onSend("hello")}
          >
            send
          </button>
        ),
      },
    );
    expect(view.queryByTestId("ai-chat-composer")).toBeNull();
    const own = view.getByTestId("own-composer");
    expect(own.getAttribute("data-placeholder")).toBe("Ask away");
    fireEvent.click(own);
    expect(await view.findByText("Done.")).toBeTruthy();
  });

  it("locks the composer while a confirmation waits", async () => {
    const { view, say } = await mount((l) => {
      l.streams.push([
        { type: "conversation", conversationId },
        {
          type: "confirm",
          callId: "c1",
          name: "createNote",
          input: { body: { title: "x" } },
        },
        { type: "end", reason: "paused" },
      ]);
    });
    await say("add a note");
    await view.findByTestId("ai-chat-confirm");
    const box = document.querySelector(
      "[data-testid='ai-chat'] textarea",
    ) as HTMLTextAreaElement;
    expect(box.disabled).toBe(true);
    expect(box.placeholder).toBe("Confirm or cancel the card to go on");
  });

  it("goes full screen between minimize and close, keeps the conversation, and comes back by its button or Escape", async () => {
    const { view, say } = await mount(
      (l) => {
        l.streams.push([
          { type: "conversation", conversationId },
          { type: "text", text: "Hello there." },
          { type: "end", reason: "stop" },
        ]);
      },
      {},
      DockLayout,
    );
    await view.findByTestId("ai-chat-dock");
    await say("hi");
    await view.findByText("Hello there.");

    const labels = () =>
      [
        ...view.getByTestId("ai-chat").querySelectorAll("button[aria-label]"),
      ].map((button) => button.getAttribute("aria-label"));
    const header = labels();
    const at = header.indexOf("Minimize");
    expect(header.slice(at, at + 3)).toEqual([
      "Minimize",
      "Full screen",
      "Close",
    ]);

    fireEvent.click(view.getByRole("button", { name: "Full screen" }));
    const dialog = await view.findByTestId("ai-chat-fullscreen");
    expect(dialog.getAttribute("role")).toBe("dialog");
    expect(view.queryByTestId("ai-chat-dock")).toBeNull();
    expect(within(dialog).getByText("Hello there.")).toBeTruthy();
    const back = within(dialog).getByRole("button", {
      name: "Exit full screen",
    });
    expect(back.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(back);
    await view.findByTestId("ai-chat-dock");
    await waitFor(() =>
      expect(view.queryByTestId("ai-chat-fullscreen")).toBeNull(),
    );
    expect(view.getByText("Hello there.")).toBeTruthy();

    fireEvent.click(view.getByRole("button", { name: "Full screen" }));
    await view.findByTestId("ai-chat-fullscreen");
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    await view.findByTestId("ai-chat-dock");
  });

  it("floats over the page's corner without a backdrop, keeps the page usable, minimizes into a pill and restores", async () => {
    const { view } = await mount(
      () => {},
      { title: "Lore", subtitle: "claude-sonnet-5-5" },
      FloatLayout,
    );

    const card = await view.findByTestId("ai-chat-float");
    expect(card.parentElement).toBe(document.body);
    expect(view.queryByRole("dialog")).toBeNull();
    expect(document.querySelector("[data-slot='drawer-overlay']")).toBeNull();
    expect(view.getByTestId("ai-chat-subtitle").textContent).toBe(
      "claude-sonnet-5-5",
    );
    // The composer is the card's last part, under the conversation.
    expect(card.querySelector("textarea")).toBeTruthy();

    // The page under it still answers a click, and the card stays.
    fireEvent.click(view.getByRole("button", { name: "Page action" }));
    expect(view.getByTestId("page-clicks").textContent).toBe("1");
    expect(view.getByTestId("ai-chat-float")).toBeTruthy();

    fireEvent.click(view.getByRole("button", { name: "Minimize" }));
    expect(view.queryByTestId("ai-chat-float")).toBeNull();
    expect(view.getByTestId("open-state").textContent).toBe("false");
    fireEvent.click(view.getByTestId("ai-chat-launcher"));
    await view.findByTestId("ai-chat-float");

    fireEvent.click(view.getByTestId("ai-chat-maximize"));
    await view.findByTestId("ai-chat-fullscreen");
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    await view.findByTestId("ai-chat-float");

    fireEvent.click(view.getByRole("button", { name: "Close" }));
    expect(view.queryByTestId("ai-chat-float")).toBeNull();
    expect(view.queryByTestId("ai-chat-launcher")).toBeNull();
  });

  it("shows the app's own mark, empty-state hero and placeholder in place of the defaults (#Q4562)", async () => {
    const { view } = await mount(
      () => {},
      {
        title: "Lore",
        icon: <span data-testid="app-mark" />,
        emptyHero: <span data-testid="app-hero" />,
        placeholder: "Ask Lore",
        suggestions: [{ label: "What is open?" }],
      },
      FloatLayout,
    );

    const header = await view.findByTestId("ai-chat-header");
    expect(within(header).getByTestId("app-mark")).toBeTruthy();
    // The card is named after the title it shows.
    expect(view.getByTestId("ai-chat-float").getAttribute("aria-label")).toBe(
      "Lore",
    );
    expect(header.querySelector(".lucide-sparkles")).toBeNull();
    expect(view.queryByTestId("ai-chat-subtitle")).toBeNull();
    const empty = view.getByTestId("ai-chat-empty");
    expect(within(empty).getByTestId("app-hero")).toBeTruthy();
    expect(empty.textContent).not.toContain("What do you want to do?");
    expect(empty.querySelector(".lucide-sparkles")).toBeNull();
    // The suggestions stay.
    expect(view.getByRole("button", { name: "What is open?" })).toBeTruthy();
    expect(
      (view.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement)
        .placeholder,
    ).toBe("Ask Lore");

    // The pill wears the same mark.
    fireEvent.click(view.getByRole("button", { name: "Minimize" }));
    const pill = view.getByTestId("ai-chat-launcher");
    expect(within(pill).getByTestId("app-mark")).toBeTruthy();
  });

  it("centres a new conversation's hero as a welcome with emptyCentered, and rests it at the bottom without", async () => {
    const { view } = await mount(
      () => {},
      { emptyHero: <span data-testid="app-hero" />, emptyCentered: true },
      FloatLayout,
    );
    const empty = await view.findByTestId("ai-chat-empty");
    expect(within(empty).getByTestId("app-hero")).toBeTruthy();
    expect(empty.className).toContain("my-auto");
    expect(empty.className).not.toContain("mt-auto");
    expect(empty.getAttribute("data-centered")).toBe("true");
  });

  it("rests a new conversation's block at the bottom by default", async () => {
    const { view } = await mount(() => {}, {}, FloatLayout);
    const empty = await view.findByTestId("ai-chat-empty");
    expect(empty.className).toContain("mt-auto");
    expect(empty.getAttribute("data-centered")).toBeNull();
  });

  it("keeps the generic sparkle, sentences and placeholder for an app that passes none", async () => {
    const { view } = await mount(() => {}, {}, FloatLayout);

    const header = await view.findByTestId("ai-chat-header");
    expect(header.querySelector(".lucide-sparkles")).toBeTruthy();
    const empty = view.getByTestId("ai-chat-empty");
    expect(empty.textContent).toContain("What do you want to do?");
    expect(empty.textContent).toContain("Ask anything about this page.");
    expect(
      (view.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement)
        .placeholder,
    ).toBe("Ask the assistant");
  });

  it("focuses the composer when it opens and when it comes back from the pill (#Q4562)", async () => {
    const { view } = await mount(() => {}, {}, FloatLayout);

    const box = await view.findByRole("textbox", { name: "Message" });
    await waitFor(() => expect(document.activeElement).toBe(box));

    fireEvent.click(view.getByRole("button", { name: "Minimize" }));
    fireEvent.click(view.getByTestId("ai-chat-launcher"));
    const again = await view.findByRole("textbox", { name: "Message" });
    await waitFor(() => expect(document.activeElement).toBe(again));
  });

  it("leaves the focus alone when focusOnOpen is off", async () => {
    const { view } = await mount(() => {}, { focusOnOpen: false }, FloatLayout);

    const box = await view.findByRole("textbox", { name: "Message" });
    expect(document.activeElement).not.toBe(box);
  });

  it("drags the floating card by its header, kept on screen, and not by its buttons (#Q4562)", async () => {
    const { view } = await mount(() => {}, {}, FloatLayout);

    const card = await view.findByTestId("ai-chat-float");
    // jsdom lays nothing out: the card's box is given.
    card.getBoundingClientRect = () =>
      ({ left: 500, top: 300, width: 400, height: 400 }) as DOMRect;
    const header = view.getByTestId("ai-chat-header");

    fireEvent.pointerDown(header, { button: 0, clientX: 600, clientY: 320 });
    fireEvent.pointerMove(header, { buttons: 1, clientX: 500, clientY: 270 });
    fireEvent.pointerUp(header, { clientX: 500, clientY: 270 });
    expect(view.getByTestId("ai-chat-float").style.transform).toBe(
      "translate(-100px, -50px)",
    );

    // Pulled far off the top left corner, it stops 8px from the edges.
    card.getBoundingClientRect = () =>
      ({ left: 400, top: 250, width: 400, height: 400 }) as DOMRect;
    fireEvent.pointerDown(header, { button: 0, clientX: 450, clientY: 260 });
    fireEvent.pointerMove(header, {
      buttons: 1,
      clientX: -2000,
      clientY: -2000,
    });
    fireEvent.pointerUp(header);
    expect(view.getByTestId("ai-chat-float").style.transform).toBe(
      "translate(-492px, -292px)",
    );

    // A move with no button down ends a drag whose `pointerup` was lost.
    fireEvent.pointerDown(header, { button: 0, clientX: 450, clientY: 260 });
    fireEvent.pointerMove(header, { buttons: 0, clientX: 300, clientY: 300 });
    fireEvent.pointerMove(header, { buttons: 1, clientX: 300, clientY: 300 });
    expect(view.getByTestId("ai-chat-float").style.transform).toBe(
      "translate(-492px, -292px)",
    );

    // A press on a header button is that button's, not a drag.
    const close = view.getByRole("button", { name: "Minimize" });
    fireEvent.pointerDown(close, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(header, { buttons: 1, clientX: 300, clientY: 300 });
    expect(view.getByTestId("ai-chat-float").style.transform).toBe(
      "translate(-492px, -292px)",
    );

    // Minimized and restored, it is where it was put; a double click on the
    // header brings it back to its corner.
    fireEvent.click(view.getByRole("button", { name: "Minimize" }));
    fireEvent.click(view.getByTestId("ai-chat-launcher"));
    const restored = await view.findByTestId("ai-chat-float");
    expect(restored.style.transform).toBe("translate(-492px, -292px)");
    fireEvent.doubleClick(view.getByTestId("ai-chat-header"));
    expect(view.getByTestId("ai-chat-float").style.transform).toBe("");
  });

  it("starts a new conversation for a new persona in the same card, which keeps where it was dragged and full screen (#Q4844)", async () => {
    const { links, view, say } = await mount(
      (l) => {
        l.streams.push([
          { type: "conversation", conversationId },
          { type: "text", text: "Hello there." },
          { type: "end", reason: "stop" },
        ]);
        l.streams.push([{ type: "end", reason: "stop" }]);
      },
      {},
      PersonaFloatLayout,
    );
    await say("hi");
    await view.findByText("Hello there.");

    const card = view.getByTestId("ai-chat-float");
    card.getBoundingClientRect = () =>
      ({ left: 500, top: 300, width: 400, height: 400 }) as DOMRect;
    const header = view.getByTestId("ai-chat-header");
    fireEvent.pointerDown(header, { button: 0, clientX: 600, clientY: 320 });
    fireEvent.pointerMove(header, { buttons: 1, clientX: 500, clientY: 270 });
    fireEvent.pointerUp(header, { clientX: 500, clientY: 270 });

    fireEvent.click(view.getByRole("button", { name: "Switch persona" }));
    await waitFor(() => expect(view.queryByText("Hello there.")).toBeNull());
    // The same card, where it was put.
    expect(view.getByTestId("ai-chat-float")).toBe(card);
    expect(card.style.transform).toBe("translate(-100px, -50px)");

    // The next turn opens a new conversation, as the new persona.
    await say("and you?");
    await waitFor(() => expect(links.bodies("chat")).toHaveLength(2));
    expect(links.bodies("chat")[1]).toMatchObject({
      conversationId: undefined,
      message: "and you?",
      persona: "agent-2",
    });

    // A resize still brings it back to its corner.
    fireEvent(window, new Event("resize"));
    await waitFor(() =>
      expect(view.getByTestId("ai-chat-float").style.transform).toBe(""),
    );
  });

  it("stays full screen when the persona changes there (#Q4844)", async () => {
    const { view } = await mount(() => {}, {}, PersonaFloatLayout);
    await view.findByTestId("ai-chat-float");
    fireEvent.click(view.getByRole("button", { name: "Full screen" }));
    await view.findByTestId("ai-chat-fullscreen");

    // The modal dialog hides the page from the accessibility tree; an app's
    // picker sits in the header, inside it.
    fireEvent.click(
      view.getByRole("button", { name: "Switch persona", hidden: true }),
    );
    expect(view.getByTestId("ai-chat-fullscreen")).toBeTruthy();
  });

  it("sends an app's request once, in a new conversation, and says it was sent (#Q4845)", async () => {
    const sent: string[] = [];
    const Requested = (props: Partial<AiChatProps>) => {
      const [request, setRequest] = useState<
        { id: string; message: string } | undefined
      >();
      return (
        <>
          <button
            type="button"
            onClick={() => setRequest({ id: "r1", message: "apply it" })}
          >
            Ask from the page
          </button>
          <AiChat
            {...props}
            mode="floating"
            open
            onOpenChange={() => {}}
            request={request}
            onRequestSent={(it) => sent.push(it.id)}
          />
        </>
      );
    };
    const { links, view, say } = await mount(
      (l) => {
        l.streams.push([
          { type: "conversation", conversationId },
          { type: "text", text: "Hello there." },
          { type: "end", reason: "stop" },
        ]);
        l.streams.push([{ type: "end", reason: "stop" }]);
      },
      {},
      Requested,
    );
    await say("hi");
    await view.findByText("Hello there.");

    fireEvent.click(view.getByRole("button", { name: "Ask from the page" }));
    await waitFor(() => expect(links.bodies("chat")).toHaveLength(2));
    expect(links.bodies("chat")[1]).toMatchObject({
      conversationId: undefined,
      message: "apply it",
    });
    expect(sent).toEqual(["r1"]);
    // The new conversation holds the request alone.
    await waitFor(() => expect(view.queryByText("Hello there.")).toBeNull());
    expect(
      view.getAllByTestId("ai-chat-user").map((it) => it.textContent),
    ).toEqual(["apply it"]);

    // The same request again sends nothing.
    fireEvent.click(view.getByRole("button", { name: "Ask from the page" }));
    expect(links.bodies("chat")).toHaveLength(2);
  });

  it("does not drag on a press in a menu the header opened, portalled out of it (#Q4827)", async () => {
    const { view } = await mount(
      () => {},
      {
        headerActions: createPortal(
          <div role="menuitemradio" aria-checked="false" data-testid="item">
            Mimi
          </div>,
          document.body,
        ),
      },
      FloatLayout,
    );

    const card = await view.findByTestId("ai-chat-float");
    card.getBoundingClientRect = () =>
      ({ left: 500, top: 300, width: 400, height: 400 }) as DOMRect;
    const header = view.getByTestId("ai-chat-header");
    const pressed = fireEvent.pointerDown(view.getByTestId("item"), {
      button: 0,
      clientX: 600,
      clientY: 320,
    });
    fireEvent.pointerMove(header, { buttons: 1, clientX: 500, clientY: 270 });

    // Not prevented, so the menu's own press goes through, and no move.
    expect(pressed).toBe(true);
    expect(view.getByTestId("ai-chat-float").style.transform).toBe("");
  });

  it("does not drag a docked panel", async () => {
    const { view } = await mount(() => {}, {}, DockLayout);

    const header = await view.findByTestId("ai-chat-header");
    expect(header.className).not.toContain("cursor-grab");
  });

  it("keeps a long code line inside its own block: the thread never scrolls sideways, and the float is wider (#Q4546)", async () => {
    const long = `lore host update my-vps --stats-history --stats-interval 60 ${"--flag ".repeat(40)}`;
    const { view, say } = await mount(
      (l) => {
        l.streams.push([
          { type: "conversation", conversationId },
          {
            type: "text",
            text: `Run:\n\n\`\`\`sh\n${long}\n\`\`\`\n\n| flag | value |\n| --- | --- |\n| a | b |\n`,
          },
          { type: "end", reason: "stop" },
        ]);
      },
      {},
      FloatLayout,
    );

    await say(`and ${"https://example.app/a/very/long/path/".repeat(6)}?`);
    const reply = await waitFor(() => {
      const found = view.getByTestId("ai-chat-assistant");
      expect(found.querySelector("pre")?.textContent?.trim()).toBe(long.trim());
      return found;
    });

    const thread = view.getByTestId("ai-chat-thread");
    expect(thread.scrollWidth).toBeLessThanOrEqual(thread.clientWidth);
    // jsdom lays nothing out, so the classes are what hold it: the thread
    // hides what is wider than it, each row is capped at the column (its
    // margin taken off) and may shrink below its content, the code block
    // scrolls on its own, and a long word or URL breaks.
    const classes = (element: Element) => element.className.split(/\s+/);
    expect(classes(thread)).toEqual(
      expect.arrayContaining(["overflow-x-hidden", "overflow-y-auto"]),
    );
    expect(classes(reply)).toEqual(
      expect.arrayContaining([
        "min-w-0",
        "max-w-[calc(100%-1rem)]",
        "break-words",
      ]),
    );
    expect(classes(view.getByTestId("ai-chat-user"))).toEqual(
      expect.arrayContaining([
        "min-w-0",
        "max-w-[calc(100%-2.5rem)]",
        "break-words",
      ]),
    );
    expect(classes(reply.querySelector("pre")!)).toContain("overflow-auto");
    // A wide table scrolls in its own box, since the thread hides overflow.
    expect(classes(reply.querySelector("table")!.parentElement!)).toContain(
      "overflow-x-auto",
    );
    // 30rem on a desktop, and never past the viewport on a phone.
    expect(classes(view.getByTestId("ai-chat-float"))).toContain(
      "w-[min(30rem,calc(100vw-2rem))]",
    );
  });

  it("docks beside the page without a backdrop, minimizes into a pill that shows a waiting action, and restores", async () => {
    const { view, say } = await mount(
      (l) => {
        l.streams.push([
          { type: "conversation", conversationId },
          {
            type: "confirm",
            callId: "c1",
            name: "createNote",
            input: { body: { title: "x" } },
          },
          { type: "end", reason: "paused" },
        ]);
      },
      {},
      DockLayout,
    );

    // In the layout's slot, a sibling of the page, and not a dialog.
    const dock = await view.findByTestId("ai-chat-dock");
    expect(dock.parentElement?.getAttribute("data-slot")).toBe("ai-chat-dock");
    expect(view.queryByRole("dialog")).toBeNull();
    expect(document.querySelector("[data-slot='drawer-overlay']")).toBeNull();

    await say("add a note");
    await view.findByTestId("ai-chat-confirm");

    fireEvent.click(view.getByRole("button", { name: "Minimize" }));
    expect(view.queryByTestId("ai-chat-dock")).toBeNull();
    expect(view.getByTestId("open-state").textContent).toBe("false");
    const pill = view.getByTestId("ai-chat-launcher");
    expect(pill.textContent).toContain("Action to approve");

    // The app's own button brings it back, conversation and card included.
    fireEvent.click(view.getByRole("button", { name: "Ask" }));
    await view.findByTestId("ai-chat-dock");
    expect(view.queryByTestId("ai-chat-launcher")).toBeNull();
    expect(view.getByTestId("ai-chat-confirm")).toBeTruthy();

    // Closing ends with no pill left behind; the pill restores too.
    fireEvent.click(view.getByRole("button", { name: "Minimize" }));
    fireEvent.click(view.getByTestId("ai-chat-launcher"));
    await view.findByTestId("ai-chat-dock");
    fireEvent.click(view.getByRole("button", { name: "Close" }));
    expect(view.queryByTestId("ai-chat-dock")).toBeNull();
    expect(view.queryByTestId("ai-chat-launcher")).toBeNull();
  });

  it("names every header button by a tooltip, as an app header's icon buttons (#Q4563)", async () => {
    const { view, say } = await mount(
      (l) => {
        l.streams.push([
          { type: "conversation", conversationId },
          { type: "text", text: "Hello." },
          { type: "end", reason: "stop" },
        ]);
      },
      {},
      (props) => (
        <TooltipProvider delay={0}>
          <FloatLayout {...props} />
        </TooltipProvider>
      ),
    );
    await say("hi");
    await view.findByText("Hello.");

    const header = view.getByTestId("ai-chat-header");
    const tooltips = () =>
      [...document.querySelectorAll('[data-slot="tooltip-content"]')].map(
        (node) => node.textContent,
      );
    for (const name of [
      "History",
      "New conversation",
      "Minimize",
      "Full screen",
      "Close",
    ]) {
      const button = within(header).getByRole("button", { name });
      // A tooltip, not a native `title`.
      expect(button.getAttribute("title")).toBeNull();
      fireEvent.pointerEnter(button, { pointerType: "mouse" });
      fireEvent.mouseEnter(button);
      fireEvent.pointerMove(button, { pointerType: "mouse" });
      fireEvent.mouseMove(button);
      await waitFor(() => expect(tooltips()).toContain(name));
      fireEvent.pointerLeave(button, { pointerType: "mouse" });
      fireEvent.mouseLeave(button);
    }
  });

  it("drops minimize and its pill when not minimizable, and closing keeps the turn running, reported to the app (#Q4563)", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const activity: AiChatActivity[] = [];
    const { view, say, links } = await mount(
      (l) => {
        l.streams.push([
          { type: "conversation", conversationId },
          { type: "text", text: "Half" },
          { wait: held },
          { type: "text", text: " and the rest." },
          { type: "end", reason: "stop" },
        ]);
      },
      {
        minimizable: false,
        onActivityChange: (value) => activity.push(value),
      },
      FloatLayout,
    );

    await view.findByTestId("ai-chat-float");
    expect(view.queryByRole("button", { name: "Minimize" })).toBeNull();
    expect(activity.at(-1)).toBe("idle");

    await say("hi");
    await view.findByTestId("ai-chat-streaming");
    await waitFor(() => expect(activity.at(-1)).toBe("running"));

    // Closed mid-answer: gone, no pill, and the turn goes on.
    fireEvent.click(view.getByRole("button", { name: "Close" }));
    expect(view.queryByTestId("ai-chat-float")).toBeNull();
    expect(view.queryByTestId("ai-chat-launcher")).toBeNull();
    expect(view.getByTestId("open-state").textContent).toBe("false");
    expect(activity.at(-1)).toBe("running");

    release();
    // The answer lands while closed: unread until the panel opens.
    await waitFor(() => expect(activity.at(-1)).toBe("unread"));
    expect(links.bodies("chat")).toHaveLength(1);

    fireEvent.click(view.getByRole("button", { name: "Ask" }));
    await view.findByText("Half and the rest.");
    await waitFor(() => expect(activity.at(-1)).toBe("idle"));
  });

  it("says nothing was answered for a turn that failed while closed, nor for a conversation loading (#Q4563)", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const activity: AiChatActivity[] = [];
    const { view, say } = await mount(
      (l) => {
        l.streams.push([
          { type: "conversation", conversationId },
          { wait: held },
          { type: "error", message: "The model is down" },
          { type: "end", reason: "error" },
        ]);
      },
      { onActivityChange: (value) => activity.push(value) },
      FloatLayout,
    );
    await say("hi");
    await waitFor(() => expect(activity.at(-1)).toBe("running"));
    fireEvent.click(view.getByRole("button", { name: "Close" }));
    release();
    await waitFor(() => expect(activity.at(-1)).toBe("idle"));
    expect(activity).not.toContain("unread");
  });

  it("reports an action waiting for approval while closed (#Q4563)", async () => {
    const activity: AiChatActivity[] = [];
    const { view, say } = await mount(
      (l) => {
        l.streams.push([
          { type: "conversation", conversationId },
          {
            type: "confirm",
            callId: "c1",
            name: "createNote",
            input: { body: { title: "x" } },
          },
          { type: "end", reason: "paused" },
        ]);
      },
      { onActivityChange: (value) => activity.push(value) },
      FloatLayout,
    );
    await say("add a note");
    await view.findByTestId("ai-chat-confirm");
    fireEvent.click(view.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(activity.at(-1)).toBe("waiting"));
  });

  it("closes a floating card with a plain fade, and brings it back whole when reopened mid-close (#Q4568)", async () => {
    window.matchMedia = matchMedia;
    const animations: Array<{
      keyframes: Keyframe[];
      onfinish: (() => void) | null;
      cancel: ReturnType<typeof vi.fn>;
    }> = [];
    const animate = vi.fn((keyframes: Keyframe[]) => {
      const animation = { keyframes, onfinish: null, cancel: vi.fn() };
      animations.push(animation);
      return animation;
    });
    (HTMLElement.prototype as any).animate = animate;
    try {
      const { view } = await mount(
        () => {},
        {
          closeTarget: () => view.getByRole("button", { name: "Ask" }),
        },
        FloatLayout,
      );
      await view.findByTestId("ai-chat-float");

      fireEvent.click(view.getByRole("button", { name: "Close" }));
      expect(view.getByTestId("open-state").textContent).toBe("false");
      // Still drawn while it closes, out of reach of a click or a reader.
      const card = view.getByTestId("ai-chat-float");
      expect(card.hasAttribute("data-closing")).toBe(true);
      expect(card.hasAttribute("inert")).toBe(true);
      // The focus goes to the app's button, where the chat opens again.
      expect(document.activeElement).toBe(
        view.getByRole("button", { name: "Ask" }),
      );
      expect(animate).toHaveBeenCalledTimes(1);
      // A fade in place, not a fold: no narrowing, no flight to the button.
      const [first, last] = animations[0]!.keyframes;
      expect(first!.opacity).toBe(1);
      expect(last!.opacity).toBe(0);
      expect(String(last!.transform)).toContain("scale(0.97)");
      expect(String(last!.transform)).not.toMatch(/scale\([^)]*,/);

      animations[0]!.onfinish?.();
      await waitFor(() =>
        expect(view.queryByTestId("ai-chat-float")).toBeNull(),
      );

      // Reopened before the close ends: it is cancelled, the card stays.
      fireEvent.click(view.getByRole("button", { name: "Ask" }));
      await view.findByTestId("ai-chat-float");
      fireEvent.click(view.getByRole("button", { name: "Close" }));
      fireEvent.click(view.getByRole("button", { name: "Ask" }));
      await waitFor(() => expect(animations[1]!.cancel).toHaveBeenCalled());
      expect(
        view.getByTestId("ai-chat-float").hasAttribute("data-closing"),
      ).toBe(false);
      // A fresh panel: the composer takes the focus, as on any open.
      await waitFor(() =>
        expect(document.activeElement).toBe(
          view.getByRole("textbox", { name: "Message" }),
        ),
      );

      // From full screen it closes at once.
      animate.mockClear();
      fireEvent.click(view.getByTestId("ai-chat-maximize"));
      const dialog = await view.findByTestId("ai-chat-fullscreen");
      animate.mockClear();
      fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
      await waitFor(() =>
        expect(view.queryByTestId("ai-chat-fullscreen")).toBeNull(),
      );
      expect(view.queryByTestId("ai-chat-float")).toBeNull();
      expect(animate).not.toHaveBeenCalled();
    } finally {
      delete (HTMLElement.prototype as any).animate;
    }
  });

  it("grows to full screen from the card, and back, as one surface (#Q4568)", async () => {
    window.matchMedia = matchMedia;
    const keyframes: Keyframe[][] = [];
    const animate = vi.fn((frames: Keyframe[]) => {
      keyframes.push(frames);
      return { onfinish: null, cancel: vi.fn() };
    });
    (HTMLElement.prototype as any).animate = animate;
    // jsdom lays nothing out: every box is the same, and not empty.
    const rect = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 480, height: 640 }) as DOMRect;
    try {
      const { view } = await mount(() => {}, {}, FloatLayout);
      await view.findByTestId("ai-chat-float");

      fireEvent.click(view.getByTestId("ai-chat-maximize"));
      const dialog = await view.findByTestId("ai-chat-fullscreen");
      await waitFor(() => expect(animate).toHaveBeenCalledTimes(1));
      // From the card's box to the dialog's own: ends on no transform.
      expect(String(keyframes[0]![0]!.transform)).toContain("translate(");
      expect(keyframes[0]!.at(-1)!.transform).toBe("none");

      fireEvent.click(within(dialog).getByTestId("ai-chat-maximize"));
      await view.findByTestId("ai-chat-float");
      await waitFor(() => expect(animate).toHaveBeenCalledTimes(2));
      expect(keyframes[1]!.at(-1)!.transform).toBe("none");
    } finally {
      HTMLElement.prototype.getBoundingClientRect = rect;
      delete (HTMLElement.prototype as any).animate;
    }
  });

  it("moves at once under reduced motion (#Q4568)", async () => {
    const animate = vi.fn(() => ({ onfinish: null, cancel: vi.fn() }));
    (HTMLElement.prototype as any).animate = animate;
    const matchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as any;
    try {
      const { view } = await mount(() => {}, {}, FloatLayout);
      await view.findByTestId("ai-chat-float");
      fireEvent.click(view.getByTestId("ai-chat-maximize"));
      const dialog = await view.findByTestId("ai-chat-fullscreen");
      fireEvent.click(within(dialog).getByTestId("ai-chat-maximize"));
      await view.findByTestId("ai-chat-float");
      fireEvent.click(view.getByRole("button", { name: "Close" }));
      await waitFor(() =>
        expect(view.queryByTestId("ai-chat-float")).toBeNull(),
      );
      expect(animate).not.toHaveBeenCalled();
    } finally {
      window.matchMedia = matchMedia;
      delete (HTMLElement.prototype as any).animate;
    }
  });

  it("renders user messages with renderUserContent without affecting assistant renderContent (#Q5622)", async () => {
    const { view, say } = await mount(
      (l) => {
        l.streams.push([
          { type: "conversation", conversationId },
          { type: "text", text: "Reply about #Q12." },
          { type: "end", reason: "stop" },
        ]);
      },
      {
        renderUserContent: (content: string) => (
          <span data-testid="custom-user-content">{`USER:${content}`}</span>
        ),
        renderContent: (content: string) => (
          <span data-testid="custom-assistant-content">{`BOT:${content}`}</span>
        ),
      },
    );

    await say("Check #Q12 please");

    await waitFor(() => {
      expect(view.getByTestId("custom-user-content").textContent).toBe(
        "USER:Check #Q12 please",
      );
      expect(view.getByTestId("custom-assistant-content").textContent).toBe(
        "BOT:Reply about #Q12.",
      );
    });
    expect(
      view
        .getByTestId("ai-chat-user")
        .querySelector('[data-testid="custom-assistant-content"]'),
    ).toBeNull();
    expect(
      view
        .getByTestId("ai-chat-assistant")
        .querySelector('[data-testid="custom-user-content"]'),
    ).toBeNull();
  });

  it("renders renderToolExtra both folded and expanded, plus renderAfterItems", async () => {
    const { view, say } = await mount(
      (l) => {
        l.streams.push([
          { type: "conversation", conversationId },
          { type: "tool_call", callId: "t1", name: "ci_run", input: {} },
          { type: "tool_result", callId: "t1", name: "ci_run" },
          { type: "text", text: "CI passed." },
          { type: "end", reason: "stop" },
        ]);
      },
      {
        renderToolExtra: (step) =>
          step.name === "ci_run" ? (
            <div data-testid="custom-tool-card">Card for {step.name}</div>
          ) : null,
        renderAfterItems: (
          <div data-testid="custom-after-items">Trailing fallback</div>
        ),
      },
    );
    await say("run ci");
    await view.findByText("CI passed.");

    // Visible while folded under the trace summary.
    expect(view.getByTestId("ai-chat-tool-trace-extras")).toBeTruthy();
    expect(view.getByTestId("custom-tool-card").textContent).toBe(
      "Card for ci_run",
    );
    expect(view.getByTestId("custom-after-items").textContent).toBe(
      "Trailing fallback",
    );

    // Expanding moves the card inline beneath the matching tool step (no duplication).
    const toggle = view
      .getByTestId("ai-chat-tool-trace")
      .querySelector("button")!;
    fireEvent.click(toggle);
    expect(view.queryByTestId("ai-chat-tool-trace-extras")).toBeNull();
    expect(view.getAllByTestId("custom-tool-card")).toHaveLength(1);
    expect(view.getByTestId("ai-chat-tool-extra").textContent).toBe(
      "Card for ci_run",
    );
  });

  it("follows new lines only while the reader is at the bottom, and jumps back on request (#Q5797)", async () => {
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    const first = new Promise<void>((resolve) => (releaseFirst = resolve));
    const second = new Promise<void>((resolve) => (releaseSecond = resolve));
    const { view, say } = await mount((l) => {
      l.streams.push([
        { type: "conversation", conversationId },
        { type: "text", text: "Looking." },
        { wait: first },
        { type: "tool_call", callId: "t1", name: "findNotes", input: {} },
        { type: "tool_result", callId: "t1", name: "findNotes" },
        { wait: second },
        { type: "tool_call", callId: "t2", name: "fileNote", input: {} },
        { type: "tool_result", callId: "t2", name: "fileNote" },
        { type: "text", text: "Done." },
        { type: "end", reason: "stop" },
      ]);
    });
    await say("file it");
    await view.findByText("Looking.");

    // jsdom lays nothing out: the thread gets a geometry of its own.
    const thread = view.getByTestId("ai-chat-thread");
    let height = 1000;
    Object.defineProperty(thread, "scrollHeight", { get: () => height });
    Object.defineProperty(thread, "clientHeight", { get: () => 200 });
    Object.defineProperty(thread, "scrollTop", { value: 800, writable: true });

    // At the bottom, a new line pulls the thread down to it.
    height = 1100;
    releaseFirst();
    await view.findByTestId("ai-chat-tool-trace");
    await waitFor(() => expect(thread.scrollTop).toBe(1100));
    expect(view.queryByTestId("ai-chat-jump-latest")).toBeNull();

    // Scrolled up to read: the next lines leave it where it is.
    thread.scrollTop = 300;
    fireEvent.scroll(thread);
    const jump = await view.findByTestId("ai-chat-jump-latest");
    expect(jump.textContent).toBe("Jump to latest");
    height = 1400;
    releaseSecond();
    await view.findByText("Done.");
    expect(thread.scrollTop).toBe(300);

    // The button goes back to the bottom, and the thread follows again.
    fireEvent.click(jump);
    expect(thread.scrollTop).toBe(1400);
    expect(view.queryByTestId("ai-chat-jump-latest")).toBeNull();
  });

  it("lands at the bottom when the reader sends a message, even scrolled up (#Q5797)", async () => {
    const { view, say, links } = await mount((l) => {
      l.streams.push([
        { type: "conversation", conversationId },
        { type: "text", text: "One." },
        { type: "end", reason: "stop" },
      ]);
    });
    await say("first");
    await view.findByText("One.");
    const thread = view.getByTestId("ai-chat-thread");
    Object.defineProperty(thread, "scrollHeight", { get: () => 900 });
    Object.defineProperty(thread, "clientHeight", { get: () => 200 });
    Object.defineProperty(thread, "scrollTop", { value: 700, writable: true });
    fireEvent.scroll(thread);
    thread.scrollTop = 100;
    fireEvent.scroll(thread);
    await view.findByTestId("ai-chat-jump-latest");

    links.streams.push([
      { type: "text", text: "Two." },
      { type: "end", reason: "stop" },
    ]);
    await say("second");
    await view.findByText("Two.");
    expect(thread.scrollTop).toBe(900);
    expect(view.queryByTestId("ai-chat-jump-latest")).toBeNull();
  });

  it("tells renderToolExtra whether the trace is folded, so an extra can show only beside its step", async () => {
    const { view, say } = await mount(
      (l) => {
        l.streams.push([
          { type: "conversation", conversationId },
          { type: "tool_call", callId: "t1", name: "ci_run", input: {} },
          { type: "tool_result", callId: "t1", name: "ci_run" },
          { type: "text", text: "CI passed." },
          { type: "end", reason: "stop" },
        ]);
      },
      {
        renderToolExtra: (step, { folded }) =>
          folded ? null : (
            <div data-testid="open-only-card">Card for {step.name}</div>
          ),
      },
    );
    await say("run ci");
    await view.findByText("CI passed.");

    expect(view.queryByTestId("ai-chat-tool-trace-extras")).toBeNull();
    expect(view.queryByTestId("open-only-card")).toBeNull();

    fireEvent.click(
      view.getByTestId("ai-chat-tool-trace").querySelector("button")!,
    );
    expect(view.getByTestId("open-only-card").textContent).toBe(
      "Card for ci_run",
    );
  });

  it("floats the composer band without a top border divider (#Q5638)", async () => {
    const { view } = await mount();
    const band = view.getByTestId("ai-chat-composer-band");
    expect(band.className.split(/\s+/)).not.toContain("border-t");
    expect(band.className).not.toContain("border-border");
  });

  it("places the sticky composer inside the full-height scroll thread, adds bottom breathing room, and reveals message actions on hover/focus (#Q5662)", async () => {
    const { view, say } = await mount(
      (links) => {
        links.streams.push([
          { type: "conversation", conversationId },
          { type: "text", text: "Here is the summary." },
          { type: "end", reason: "stop" },
        ]);
      },
      {
        emptyCentered: true,
        renderMessageActions: () => (
          <button type="button" data-testid="custom-copy">
            Copy
          </button>
        ),
      },
      FloatLayout,
    );

    const floatCard = await view.findByTestId("ai-chat-float");
    // The page's own surface, in light and in dark (#Q5870).
    expect(floatCard.className.split(/\s+/)).toContain("bg-background");
    expect(floatCard.className).toContain(
      "[--ai-chat-surface:var(--background)]",
    );
    expect(floatCard.className).not.toContain("dark:bg-");

    const thread = view.getByTestId("ai-chat-thread");
    const inner = view.getByTestId("ai-chat-thread-inner");
    const band = view.getByTestId("ai-chat-composer-band");

    // Composer sits inside the scroll container as a sticky footer so the
    // vertical scrollbar reaches the bottom of the chat pane.
    expect(thread.contains(band)).toBe(true);
    expect(band.className.split(/\s+/)).toEqual(
      expect.arrayContaining(["sticky", "bottom-0", "mt-auto", "shrink-0"]),
    );
    expect(band.className).toContain(
      "bg-[var(--ai-chat-surface,var(--background))]",
    );
    expect(inner.className.split(/\s+/)).toEqual(
      expect.arrayContaining(["grow", "shrink-0", "pb-4"]),
    );

    await say("hello");
    await view.findByText("Here is the summary.");

    // Non-empty threads get generous bottom spacing above the composer.
    expect(inner.className.split(/\s+/)).toContain("pb-10");

    // Assistant message actions stay in the DOM to reserve height, hidden
    // until hover or keyboard focus-within on the assistant message block.
    const assistant = view.getByTestId("ai-chat-assistant");
    const actions = view.getByTestId("ai-chat-message-actions");
    expect(assistant.className.split(/\s+/)).toContain("group/message");
    expect(actions.className.split(/\s+/)).toEqual(
      expect.arrayContaining([
        "opacity-0",
        "pointer-events-none",
        "group-hover/message:opacity-100",
        "group-hover/message:pointer-events-auto",
        "group-focus-within/message:opacity-100",
        "group-focus-within/message:pointer-events-auto",
      ]),
    );
    expect(within(actions).getByTestId("custom-copy")).toBeTruthy();
  });
});
