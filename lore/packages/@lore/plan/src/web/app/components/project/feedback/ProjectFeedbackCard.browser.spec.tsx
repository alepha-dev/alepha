import { I18n } from "@lore/core/web";
import { render } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { describe, it } from "vitest";

import type { FeedbackResource } from "../../../../../api/schemas/feedbackResourceSchema.ts";
import { PlanI18n } from "../../../services/PlanI18n.ts";
import ProjectFeedbackCard from "./ProjectFeedbackCard.tsx";

const feedback: FeedbackResource = {
  id: 42,
  shortId: 1,
  projectId: 1,
  title: "The button does nothing",
  description: "Clicking Save is a no-op.",
  status: "pending",
  createdAt: "2026-08-26T10:00:00.000Z",
  untrusted: false,
  attachments: [],
  tags: [],
};

/**
 * The list card's trust marker (#Q4726): the detail header's shield, small,
 * after the reporter. Never a word in the meta line.
 */
describe("ProjectFeedbackCard - trust marker", () => {
  const show = async (item: FeedbackResource) => {
    const alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(PlanI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    return render(
      <AlephaContext.Provider value={alepha}>
        <ProjectFeedbackCard feedback={item} onClick={() => {}} />
      </AlephaContext.Provider>,
    );
  };

  it("draws no marker on a team-written item", async ({ expect }) => {
    const view = await show(feedback);
    await view.findByText("The button does nothing", { exact: false });
    expect(view.queryByTestId("feedback-card-untrusted")).toBeNull();
  });

  it("marks an untrusted item with a shield icon", async ({ expect }) => {
    const view = await show({ ...feedback, untrusted: true });
    const marker = await view.findByTestId("feedback-card-untrusted");
    expect(marker.getAttribute("aria-label")).toBe("Untrusted");
    expect(marker.getAttribute("data-trusted")).toBe("false");
    expect(marker.textContent).toBe("");
    expect(marker.querySelector("svg")).not.toBeNull();
  });

  it("says who trusted a trusted item", async ({ expect }) => {
    const view = await show({
      ...feedback,
      untrusted: true,
      trustedAt: "2026-11-23T20:00:00.000Z",
      truster: {
        id: "00000000-0000-4000-8000-000000000001",
        name: "Ada Lovelace",
      },
    } as FeedbackResource);
    const marker = await view.findByTestId("feedback-card-untrusted");
    expect(marker.getAttribute("aria-label")).toBe("Trusted by Ada Lovelace");
    expect(marker.getAttribute("data-trusted")).toBe("true");
  });
});
