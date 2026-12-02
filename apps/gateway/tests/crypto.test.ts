import { randomBytes } from "node:crypto";
import { describe, expect, test } from "vite-plus/test";
import { decryptSecret, encryptSecret, maskSecret } from "../src/provider/crypto";

const key = randomBytes(32);

describe("provider secret crypto", () => {
  test("round-trips and uses a fresh IV each time", () => {
    const a = encryptSecret("sk-secret", key);
    const b = encryptSecret("sk-secret", key);
    expect(a).not.toBe(b);
    expect(decryptSecret(a, key)).toBe("sk-secret");
  });

  test("rejects a wrong key", () => {
    expect(() => decryptSecret(encryptSecret("sk-secret", key), randomBytes(32))).toThrow();
  });

  test("rejects tampered ciphertext", () => {
    const buf = Buffer.from(encryptSecret("sk-secret", key), "base64");
    buf[buf.length - 1]! ^= 1;
    expect(() => decryptSecret(buf.toString("base64"), key)).toThrow();
  });

  test("masks keys for display", () => {
    expect(maskSecret("sk-0123456789abcdef")).toBe("sk-****cdef");
    expect(maskSecret("short")).toBe("****");
  });
});
