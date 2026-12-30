import { describe, expect, it } from "vitest";
import { mismatches } from "../src/evals/oracle-check";

const result = { total: { orders: 2, revenue: 0.1 + 0.2 }, rows: [{ customer: "Ali", revenue: 10 }, { customer: "Sana", revenue: 5 }], groups: 9 };

describe("comparing a result with the oracle", () => {
  it("passes when every answer in the oracle matches, and ignores fields it says nothing about", () => {
    expect(mismatches({ total: { orders: 2, revenue: 0.3 }, rows: [{ customer: "Ali" }, { customer: "Sana" }] }, result)).toEqual([]);
  });
  it("catches one cent", () => {
    expect(mismatches({ total: { revenue: 0.31 } }, result)).toHaveLength(1);
  });
  it("catches a wrong order, an extra row, a missing field and a wrong count", () => {
    expect(mismatches({ rows: [{ customer: "Sana" }, { customer: "Ali" }] }, result)).toHaveLength(2);
    expect(mismatches({ rows: [{ customer: "Ali" }] }, result)).toEqual(["result.rows: expected 1 rows, got 2"]);
    expect(mismatches({ matching: { orders: 0 } }, result)).toHaveLength(1);
    expect(mismatches({ total: { orders: 3 } }, result)).toHaveLength(1);
  });
});
