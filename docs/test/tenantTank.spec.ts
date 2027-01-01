import { describe, expect, it } from "vitest";

import {
  FIRST_TENANT,
  monthlyCost,
  tenantName,
} from "../src/components/blog/tenantTank.ts";

describe("monthlyCost", () => {
  it("stays at the plan's $5 up to six tenants", () => {
    for (let tenants = 0; tenants <= 6; tenants++) {
      expect(monthlyCost(tenants)).toBe(5);
    }
  });

  it("bills what passes the plan's included usage from the seventh on", () => {
    // 5M CPU ms, 0.6 GB of D1 and 1.2 GB of R2 over.
    expect(monthlyCost(7)).toBeCloseTo(5 + 0.1 + 0.45 + 0.0222, 4);
    // 24 tenants also pass the 10 million requests, by 2 million.
    expect(monthlyCost(24)).toBeCloseTo(5 + 0.6 + 1.8 + 10.65 + 0.5254, 4);
  });
});

describe("tenantName", () => {
  it("draws three words", () => {
    expect(tenantName([], () => 0)).toBe(FIRST_TENANT);
  });

  it("draws again when the name is taken", () => {
    const draws = [0, 0, 0, 0.99, 0.99, 0.99];
    const name = tenantName([FIRST_TENANT], () => draws.shift() ?? 0);
    expect(name).toBe("Dramatic Legendary Muffin");
  });
});
