// Runs against the real local Docker daemon and the `cloud-harness/sandbox:dev` image.
// Skipped automatically when either is unavailable. Build the image with `pnpm sandbox:build`.
// Set REQUIRE_DOCKER=1 (CI does) to fail instead of skip, so a missing image cannot go unnoticed.
import type { GatewaySseEvent } from "@repo/shared";
import Docker from "dockerode";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, test } from "vite-plus/test";
import { openDatabase } from "../src/db/database";
import { sessions } from "../src/db/schema";
import { createSessionRuntime } from "../src/runtime/default-session-runtime";
import { DockerSandboxProvider, SESSION_LABEL } from "../src/runtime/docker-sandbox-provider";
import type { SessionRuntime } from "../src/runtime/session-runtime";

const IMAGE = process.env.SANDBOX_IMAGE ?? "cloud-harness/sandbox:dev";
const docker = new Docker();
let available = false;
// Unique per run: cleanup finds every container this file created by label, even after a failure.
const RUN = `docker-test-${Date.now().toString(36)}`;

beforeAll(async () => {
  try {
    await docker.ping();
    await docker.getImage(IMAGE).inspect();
    available = true;
  } catch (err) {
    available = false;
    if (process.env.REQUIRE_DOCKER) {
      throw new Error(`REQUIRE_DOCKER is set but Docker or image ${IMAGE} is unavailable`, {
        cause: err,
      });
    }
  }
});

afterEach(async () => {
  if (!available) return;
  const leftovers = await docker.listContainers({
    all: true,
    filters: { label: [`${SESSION_LABEL}=${RUN}`] },
  });
  for (const c of leftovers) {
    await docker
      .getContainer(c.Id)
      .remove({ force: true, v: true })
      .catch(() => {});
  }
});

async function waitHealthy(p: DockerSandboxProvider, id: string) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (await p.checkHealth(id)) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("sandbox never became healthy");
}

describe("DockerSandboxProvider (real Docker)", () => {
  test("create, stop, restart keeps the filesystem, destroy", async (ctx) => {
    if (!available) ctx.skip();
    const p = new DockerSandboxProvider({ image: IMAGE });
    const a = await p.createAndStart({ sessionId: RUN, env: { SANDBOX_TOKEN: "t" } });
    await waitHealthy(p, a.sandboxId);
    expect(await p.listOwned()).toContainEqual({
      sandboxId: a.sandboxId,
      sessionId: RUN,
    });

    const c = docker.getContainer(a.sandboxId);
    const exec = await c.exec({ Cmd: ["sh", "-c", "echo kept > /workspace/marker"] });
    await exec.start({});
    await new Promise((r) => setTimeout(r, 300));

    await p.stop(a.sandboxId);
    expect(await p.checkHealth(a.sandboxId)).toBe(false);
    await p.stop(a.sandboxId); // idempotent

    const b = await p.createAndStart({ sessionId: RUN, sandboxId: a.sandboxId, env: {} });
    expect(b.sandboxId).toBe(a.sandboxId);
    await waitHealthy(p, b.sandboxId);
    const read = await c.exec({ Cmd: ["cat", "/workspace/marker"], AttachStdout: true });
    const stream = await read.start({});
    const out = await new Promise<string>((resolve) => {
      let buf = "";
      stream.on("data", (d: Buffer) => (buf += d.toString("utf8")));
      stream.on("end", () => resolve(buf));
    });
    expect(out).toContain("kept");

    await p.destroy(a.sandboxId);
    await p.destroy(a.sandboxId); // idempotent
    await expect(c.inspect()).rejects.toMatchObject({ statusCode: 404 });
  }, 90_000);

  test("SessionRuntime boots real dsh and completes the ACP handshake (no API key needed)", async (ctx) => {
    if (!available) ctx.skip();
    const db = openDatabase(":memory:");
    const now = Date.now();
    db.insert(sessions)
      .values({
        id: RUN,
        title: "t",
        providerId: "p",
        model: "deepseek-v4-flash",
        lastActiveAt: now,
        createdAt: now,
      })
      .run();
    const sandboxes = new DockerSandboxProvider({ image: IMAGE });
    let runtime: SessionRuntime | undefined;
    try {
      runtime = await createSessionRuntime({ db, sandboxes, launchEnv: async () => ({}) });
      // Cancelling during boot runs sandbox start + initialize + session/new, then skips the model call.
      const { turnId } = await runtime.prompt(RUN, "hello");
      await runtime.cancel(RUN);
      const seen: GatewaySseEvent[] = [];
      const ac = new AbortController();
      setTimeout(() => ac.abort(), 60_000).unref();
      for await (const { event } of runtime.subscribe(RUN, 0, ac.signal)) {
        seen.push(event);
        if (
          (event.type === "turn.completed" || event.type === "turn.error") &&
          event.turnId === turnId
        )
          break;
      }
      ac.abort();
      const statuses = seen.flatMap((e) => (e.type === "sandbox.lifecycle" ? [e.status] : []));
      expect(statuses).toEqual(["creating", "booting", "acp_handshaking", "ready"]);
      expect(seen.at(-1)).toMatchObject({ type: "turn.completed", stopReason: "cancelled" });
      const row = db.select().from(sessions).where(eq(sessions.id, RUN)).get()!;
      expect(row.acpSessionId).toBeTruthy();
    } finally {
      await runtime?.close();
    }
  }, 120_000);
});
