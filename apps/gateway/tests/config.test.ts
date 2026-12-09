import { randomBytes } from "node:crypto";
import { describe, expect, test } from "vite-plus/test";
import { isLoopback, loadConfig } from "../src/config";

const key = randomBytes(32).toString("base64");
const base = { PROVIDER_ENC_KEY: key };

describe("loadConfig security defaults", () => {
  test("binds to loopback by default", () => {
    expect(loadConfig({ ...base, GATEWAY_TOKEN: "t" }).host).toBe("127.0.0.1");
  });

  test("refuses to start without a token", () => {
    expect(() => loadConfig(base)).toThrow(/GATEWAY_TOKEN is required/);
    expect(() => loadConfig({ ...base, GATEWAY_TOKEN: "" })).toThrow(/GATEWAY_TOKEN is required/);
  });

  test("ALLOW_INSECURE_NO_AUTH=1 permits no token on loopback only", () => {
    const insecure = { ...base, ALLOW_INSECURE_NO_AUTH: "1" };
    expect(loadConfig(insecure).gatewayToken).toBeUndefined();
    expect(loadConfig({ ...insecure, GATEWAY_HOST: "localhost" }).gatewayToken).toBeUndefined();
    expect(() => loadConfig({ ...insecure, GATEWAY_HOST: "0.0.0.0" })).toThrow(/non-loopback/);
    expect(() => loadConfig({ ...insecure, GATEWAY_HOST: "192.168.1.5" })).toThrow(/non-loopback/);
  });

  test("a token allows binding to other interfaces", () => {
    const c = loadConfig({ ...base, GATEWAY_TOKEN: "t", GATEWAY_HOST: "0.0.0.0" });
    expect(c.host).toBe("0.0.0.0");
    expect(c.gatewayToken).toBe("t");
  });

  test("only the exact value 1 enables insecure mode", () => {
    expect(() => loadConfig({ ...base, ALLOW_INSECURE_NO_AUTH: "true" })).toThrow(/required/);
  });
});

describe("loadConfig validation", () => {
  const ok = { ...base, GATEWAY_TOKEN: "t" };

  test("requires a 32-byte encryption key", () => {
    expect(() => loadConfig({ GATEWAY_TOKEN: "t" })).toThrow(/PROVIDER_ENC_KEY is required/);
    expect(() =>
      loadConfig({ GATEWAY_TOKEN: "t", PROVIDER_ENC_KEY: Buffer.alloc(16).toString("base64") }),
    ).toThrow(/32 bytes/);
  });

  test("rejects an unknown sandbox driver", () => {
    expect(() => loadConfig({ ...ok, SANDBOX_DRIVER: "k8s" })).toThrow(/SANDBOX_DRIVER/);
  });
});

describe("loadConfig HTTP hardening", () => {
  const ok = { ...base, GATEWAY_TOKEN: "t" };

  test("CORS is off and the rate limit is 600/min by default", () => {
    const c = loadConfig(ok);
    expect(c.corsOrigins).toEqual([]);
    expect(c.rateLimitPerMin).toBe(600);
  });

  test("CORS_ORIGINS is a trimmed comma list; RATE_LIMIT_PER_MIN=0 disables limiting", () => {
    const c = loadConfig({
      ...ok,
      CORS_ORIGINS: " http://a.test , ,http://b.test ",
      RATE_LIMIT_PER_MIN: "0",
    });
    expect(c.corsOrigins).toEqual(["http://a.test", "http://b.test"]);
    expect(c.rateLimitPerMin).toBe(0);
  });
});

describe("isLoopback", () => {
  test.each([
    ["127.0.0.1", true],
    ["127.1.2.3", true],
    ["localhost", true],
    ["::1", true],
    ["0.0.0.0", false],
    ["192.168.0.2", false],
    ["::", false],
    ["127.0.0.1.evil.com", false],
  ])("%s -> %s", (host, expected) => {
    expect(isLoopback(host)).toBe(expected);
  });
});
