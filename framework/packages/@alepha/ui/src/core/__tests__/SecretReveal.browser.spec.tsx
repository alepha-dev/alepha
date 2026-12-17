import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { SecretReveal } from "../SecretReveal.tsx";
import { SecretRevealDialog } from "../SecretRevealDialog.tsx";

describe("SecretReveal & SecretRevealDialog", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (node: React.ReactNode) => {
    alepha = Alepha.create().with(AlephaReactI18n);
    await alepha.start();
    return render(
      <AlephaContext.Provider value={alepha}>{node}</AlephaContext.Provider>,
    );
  };

  it("SecretReveal renders inline secret, copy button, and calls onDismiss", async () => {
    const onDismiss = vi.fn();
    await mount(
      <SecretReveal
        secret="tok_inline_123"
        title="Copy this token once"
        testId="inline-secret"
        onDismiss={onDismiss}
      />,
    );

    expect(screen.getByTestId("inline-secret").textContent).toBe(
      "tok_inline_123",
    );
    expect(screen.getByText("Copy this token once")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("SecretRevealDialog supports multi-item credentials and dialogTestId", async () => {
    const onClose = vi.fn();
    await mount(
      <SecretRevealDialog
        items={[
          {
            label: "Username",
            value: "acme",
            copyLabel: "Copy username",
            testId: "cred-user",
          },
          {
            label: "Password",
            value: "s3cret",
            copyLabel: "Copy password",
            testId: "cred-pass",
          },
        ]}
        title="Site credential"
        dialogTestId="cred-dialog"
        onClose={onClose}
      />,
    );

    expect(screen.getByTestId("cred-dialog")).toBeTruthy();
    expect(screen.getByTestId("cred-user").textContent).toBe("acme");
    expect(screen.getByTestId("cred-pass").textContent).toBe("s3cret");
    expect(screen.getByRole("button", { name: "Copy username" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy password" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("SecretRevealDialog respects dismissible={false} on Escape", async () => {
    const onClose = vi.fn();
    await mount(
      <SecretRevealDialog
        secret="whsec_keep"
        dismissible={false}
        secretTestId="whsec"
        title="Signing secret"
        doneLabel="I have copied it"
        onClose={onClose}
      />,
    );

    expect(screen.getByTestId("whsec").textContent).toBe("whsec_keep");
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "I have copied it" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });
});
