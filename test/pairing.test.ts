import { describe, expect, it } from "vitest";
import { NOT_PAIRED, PAIR_WINDOW_MS, pairingOpen, setupResponse } from "../src/pairing";

const now = Date.parse("2026-11-10T12:00:00-08:00");
const pairUntil = now + PAIR_WINDOW_MS;
const open = { pairUntil, paired: NOT_PAIRED, now, id: "AA:BB:CC:DD:EE:FF", token: "tok" };
const closed = { status: 404, body: { status: 404 } };

describe("setupResponse", () => {
  it("is closed until a window is opened", () => {
    expect(setupResponse({ ...open, pairUntil: undefined })).toEqual(closed);
  });
  it("gives the token to the first device in an open window, and records it", () => {
    expect(setupResponse(open)).toEqual({
      status: 200,
      body: { status: 200, api_key: "tok", friendly_id: "VSMP", message: "VSMP" },
      paired: { mac: "AA:BB:CC:DD:EE:FF", at: now, window: pairUntil },
    });
  });
  it("a device paired in an earlier window doesn't close a new one", () => {
    const earlier = { mac: "11:22:33:44:55:66", at: now - 86_400_000, window: now - 86_400_000 };
    expect(setupResponse({ ...open, paired: earlier }).status).toBe(200);
  });
  it("is used up once a device has paired in this window", () => {
    const paired = { mac: "11:22:33:44:55:66", at: now, window: pairUntil };
    expect(setupResponse({ ...open, paired, now: now + 1000 })).toEqual(closed);
  });
  it("expires", () => {
    expect(setupResponse({ ...open, now: pairUntil })).toEqual(closed);
  });
  it("refuses a missing ID or a missing token the same way", () => {
    expect(setupResponse({ ...open, id: null })).toEqual(closed);
    expect(setupResponse({ ...open, id: "" })).toEqual(closed);
    expect(setupResponse({ ...open, token: undefined })).toEqual(closed);
  });
  it("refuses an ID that is too long or isn't a plain token", () => {
    expect(setupResponse({ ...open, id: "A".repeat(65) })).toEqual(closed);
    expect(setupResponse({ ...open, id: "AA:BB<script>" })).toEqual(closed);
  });
  it("is closed with no paired.json to write against", () => {
    expect(setupResponse({ ...open, paired: null })).toEqual(closed);
  });
});

describe("pairingOpen", () => {
  it("follows the window", () => {
    expect(pairingOpen(undefined, null, now)).toBe(false);
    expect(pairingOpen(pairUntil, NOT_PAIRED, now)).toBe(true);
    expect(pairingOpen(pairUntil, NOT_PAIRED, pairUntil)).toBe(false);
    expect(pairingOpen(pairUntil, { mac: "x", at: now, window: pairUntil }, now)).toBe(false);
  });
});
