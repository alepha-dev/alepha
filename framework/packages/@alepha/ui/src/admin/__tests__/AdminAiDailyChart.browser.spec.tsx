import { render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { AdminAiDailyChart } from "../AdminAiDailyChart.tsx";

const day = (date: string, inputTokens: number, outputTokens: number) => ({
  day: date,
  inputTokens,
  outputTokens,
  cachedInputTokens: 0,
  calls: 1,
});

/**
 * The per-day bars of the admin AI usage page: one column per day of the
 * month, a quiet day an empty one, heights against the busiest day.
 */
describe("AdminAiDailyChart", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  it("draws every day of the month, February's 28 included", async () => {
    alepha = Alepha.create().with(AlephaReactI18n);
    await alepha.start();
    render(
      <AlephaContext.Provider value={alepha}>
        <AdminAiDailyChart
          month="2026-02"
          days={[day("2026-02-03", 300, 100), day("2026-02-10", 100, 100)]}
        />
      </AlephaContext.Provider>,
    );

    const bars = screen.getAllByRole("img");
    expect(bars).toHaveLength(28);

    const busiest = screen.getByRole("img", { name: /^2026-02-03:/ });
    const [output, input] = [...busiest.children] as HTMLElement[];
    expect(input?.style.height).toBe("75%");
    expect(output?.style.height).toBe("25%");

    const quiet = screen.getByRole("img", { name: /^2026-02-01:/ });
    expect((quiet.children[1] as HTMLElement).style.height).toBe("0%");
  });
});
