// @vitest-environment jsdom
import { TooltipProvider } from "@alepha/ui";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { useState } from "react";
import { afterEach, describe, it } from "vitest";

import AssistantComposer from "./AssistantComposer.tsx";
import AssistantQuotable from "./AssistantQuotable.tsx";

interface HarnessProps {
  onSend: (message: string) => void;
}

/**
 * A reply and the composer, joined by the quote as `AssistantPanel` joins
 * them.
 */
const Harness = (props: HarnessProps) => {
  const [quote, setQuote] = useState<string | undefined>();
  return (
    <>
      <AssistantQuotable onQuote={setQuote}>
        <p data-testid="reply">
          {"Deploy runs after Verify is green.\nThen lore ships first."}
        </p>
      </AssistantQuotable>
      <p data-testid="outside">Outside any reply.</p>
      <AssistantComposer
        busy={false}
        waiting={false}
        onSend={props.onSend}
        onStop={() => {}}
        onClear={() => {}}
        quote={quote}
        onClearQuote={() => setQuote(undefined)}
      />
    </>
  );
};

describe("AssistantQuotable (#Q5755)", () => {
  afterEach(() => {
    window.getSelection()?.removeAllRanges();
    cleanup();
  });

  const mount = () => {
    const sent: string[] = [];
    render(
      <AlephaContext.Provider value={Alepha.create()}>
        <TooltipProvider>
          <Harness onSend={(message) => sent.push(message)} />
        </TooltipProvider>
      </AlephaContext.Provider>,
    );
    return sent;
  };

  /**
   * Selects `text` inside the element, then releases the mouse over it.
   */
  const select = (testId: string, text: string) => {
    const element = screen.getByTestId(testId);
    const node = element.firstChild!;
    const start = node.textContent!.indexOf(text);
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, start + text.length);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    fireEvent.mouseUp(element);
  };

  const typeAndSend = (text: string) => {
    fireEvent.change(screen.getByTestId("assistant-composer-input"), {
      target: { value: text },
    });
    fireEvent.click(screen.getByTestId("assistant-composer-send"));
  };

  it("offers Quote over a selection in a reply, and nothing over one outside it or a collapsed one", async ({
    expect,
  }) => {
    mount();

    select("outside", "Outside");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(screen.queryByTestId("assistant-quote-popup")).toBeNull();

    select("reply", "Verify is green");
    expect(await screen.findByTestId("assistant-quote-popup")).toBeTruthy();

    // The selection collapses: the popup goes.
    window.getSelection()!.collapseToStart();
    fireEvent(document, new Event("selectionchange"));
    await waitFor(() => {
      expect(screen.queryByTestId("assistant-quote-popup")).toBeNull();
    });
  });

  it("quotes into a removable chip, and sends the passage as a blockquote before the message, then clears it", async ({
    expect,
  }) => {
    const sent = mount();

    select("reply", "Verify is green");
    fireEvent.click(await screen.findByTestId("assistant-quote-action"));
    const chip = screen.getByTestId("assistant-quote-chip");
    expect(chip.textContent).toContain("“Verify is green”");
    expect(screen.queryByTestId("assistant-quote-popup")).toBeNull();

    // Removed, it sends nothing quoted.
    fireEvent.click(screen.getByTestId("assistant-quote-remove"));
    expect(screen.queryByTestId("assistant-quote-chip")).toBeNull();
    typeAndSend("Plain question");
    expect(sent).toEqual(["Plain question"]);

    // Quoted across two lines, each line goes in the blockquote.
    select("reply", "green.\nThen lore");
    fireEvent.click(await screen.findByTestId("assistant-quote-action"));
    typeAndSend("Why in that order?");
    expect(sent[1]).toBe("> green.\n> Then lore\n\nWhy in that order?");
    expect(screen.queryByTestId("assistant-quote-chip")).toBeNull();
  });
});
