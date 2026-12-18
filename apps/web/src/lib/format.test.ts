import { describe, expect, it } from "vitest";
import { friendlyError } from "./format.js";
import { LiveCallError } from "./live/errors.js";

describe("friendlyError — live call", () => {
  it("explains that both connection methods failed without leaking SDK text", () => {
    const err = new LiveCallError("unavailable", "WebRTC SDP signaling request failed. / WebSocket closed 1006");
    const friendly = friendlyError(err);
    expect(friendly.title).toBe("The tutor is unavailable");
    expect(friendly.message).toMatch(/Google's live tutor service/);
    expect(friendly.message).toMatch(/temporarily unavailable/);
    expect(friendly.message).toMatch(/try again/i);
    expect(friendly.message).not.toMatch(/WebRTC|WebSocket|SDP|1006/);
  });

  it("keeps the existing copy for a quota error", () => {
    const friendly = friendlyError(new LiveCallError("quota", "The Gemini quota is used up."));
    expect(friendly).toEqual({ title: "Daily limit reached", message: "The Gemini quota is used up." });
  });
});
