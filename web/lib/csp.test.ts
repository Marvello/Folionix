import { describe, it, expect } from "vitest";
import { contentSecurityPolicy, isHttps } from "./csp";

describe("csp", () => {
  it("asks for upgrade-insecure-requests only on https pages", () => {
    expect(contentSecurityPolicy("n", true)).toContain("upgrade-insecure-requests");
    expect(contentSecurityPolicy("n", false)).not.toContain("upgrade-insecure-requests");
  });

  it("reads https from the forwarding proxy first, then the URL", () => {
    expect(isHttps(new Headers({ "x-forwarded-proto": "https" }), "http:")).toBe(true);
    expect(isHttps(new Headers({ "x-forwarded-proto": "https,http" }), "http:")).toBe(true);
    expect(isHttps(new Headers(), "https:")).toBe(true);
    expect(isHttps(new Headers(), "http:")).toBe(false);
  });
});
