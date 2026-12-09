import { describe, expect, it } from "vitest";
import { explainFailure, providerMessage, withoutIds } from "./failure.js";

describe("explainFailure", () => {
  it("says a rejected key in plain words and offers the Models page", () => {
    expect(explainFailure({ cause: "api_error", code: "auth", status: 401 }, "invalid x-api-key")).toEqual({
      title: "Sign-in failed",
      sentence: "The model provider didn't accept the key or sign-in for this model.",
      action: { act: "settings-models", label: "Open Models settings" },
      detail: "invalid x-api-key",
    });
  });

  it("offers another model where waiting won't help or the model can't take it", () => {
    for (const code of ["quota", "rate_limit", "overloaded", "context_length", "bad_request"] as const) {
      expect(explainFailure({ cause: "api_error", code }, "x").action?.act).toBe("pick-model");
    }
  });

  it("asks to send again where a retry is the fix, with no button", () => {
    for (const code of ["network", "timeout", "server"] as const) {
      const f = explainFailure({ cause: "api_error", code }, "x");
      expect(f.action).toBeUndefined();
      expect(f.sentence).toMatch(/send your message again/i);
    }
  });

  it("sends a privacy block to the Safety page", () => {
    expect(explainFailure({ cause: "privacy" }, "").action).toEqual({ act: "settings-safety", label: "Open Safety settings" });
  });
});

describe("providerMessage", () => {
  it("keeps a JSON body's message and drops links that can carry an account", () => {
    const raw = '{"type":"error","error":{"type":"permission_error","message":"Your subscription has ended. Get it back at https://example.invalid/console/wrk_123/go?comeback=1."},"metadata":{"workspace":"wrk_123"}}';
    expect(providerMessage(raw)).toBe("Your subscription has ended.");
  });

  it("reads a JSON body after a prefix, and leaves plain text alone", () => {
    expect(providerMessage('429 {"message":"slow down"}')).toBe("slow down");
    expect(providerMessage("usage limit reached")).toBe("usage limit reached");
  });

  it("takes out ids a provider writes without a link", () => {
    expect(providerMessage('{"error":{"message":"Organization org-AbC123xyz has no access to this model."}}')).toBe("Organization [id] has no access to this model.");
    expect(providerMessage("Workspace wrk_123 is over its limit for acct_9f8e7d.")).toBe("Workspace [id] is over its limit for [id].");
    expect(withoutIds("billing for jane.doe@example.com on 123e4567-e89b-12d3-a456-426614174000")).toBe("billing for [id] on [id]");
    expect(withoutIds("request id req8f3k2l9q0w1e2r3t4y5u stopped")).toBe("request id [id] stopped");
  });

  it("leaves ordinary words, numbers and model names", () => {
    expect(withoutIds("rate limit of 50 requests per minute reached for claude-sonnet-5-5")).toBe("rate limit of 50 requests per minute reached for claude-sonnet-5-5");
    expect(withoutIds("prompt is too long: 210000 tokens > 200000 maximum")).toBe("prompt is too long: 210000 tokens > 200000 maximum");
  });

  it("cuts a long message to one short line", () => {
    expect(providerMessage("a".repeat(300))).toHaveLength(200);
  });
});
