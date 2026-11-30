import { describe, it, expect } from "vitest";
import { orThrow } from "./actionResult";

describe("orThrow", () => {
  it("rethrows an action's error message and passes success through", () => {
    expect(() => orThrow({ error: "Cannot sell 3 lots; only 2 held" })).toThrow("Cannot sell 3 lots; only 2 held");
    expect(() => orThrow({})).not.toThrow();
    expect(() => orThrow(undefined)).not.toThrow();
  });
});
