import { describe, expect, test } from "vite-plus/test";
import { parseResumeSeq, toSseFrame, type SequencedEvent } from "../src/index.ts";

describe("toSseFrame", () => {
  test("uses seq as SSE id so browsers resume with Last-Event-ID", () => {
    const e: SequencedEvent = {
      seq: 42,
      event: { type: "sandbox.lifecycle", sessionId: "s1", status: "ready", timestamp: 1 },
    };
    const frame = toSseFrame(e);
    expect(frame.startsWith("id: 42\n")).toBe(true);
    expect(frame.endsWith("\n\n")).toBe(true);
    const data = frame
      .split("\n")
      .find((l) => l.startsWith("data: "))!
      .slice(6);
    expect(JSON.parse(data)).toEqual(e);
  });
});

describe("parseResumeSeq", () => {
  test.each([
    [undefined, 0],
    [null, 0],
    ["", 0],
    ["17", 17],
    ["-3", 0],
    ["abc", 0],
    ["1.5", 0],
  ])("%s -> %s", (raw, expected) => {
    expect(parseResumeSeq(raw)).toBe(expected);
  });
});
