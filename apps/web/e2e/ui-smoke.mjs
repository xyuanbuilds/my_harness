// Browser smoke test (INIT.md §7 M4 acceptance, minus the real model).
// Starts its own gateway (local sandbox driver + scripted fake agent) and the Vite dev server on
// free ports, then drives them with an installed Chrome. Needs no Docker and no API key.
//
//   pnpm e2e:ui                         # builds what it needs, then runs this file
//   CHROME_PATH=/path/to/chrome ...     # use a specific browser instead of the system Chrome
//   HEADED=1 ...                        # watch it run
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const TOKEN = "e2e-token";
const children = [];
let tmp;

const log = (m) => console.log(`- ${m}`);
function assert(cond, msg) {
  if (!cond) throw new Error(`assertion failed: ${msg}`);
}

async function freePort() {
  const srv = createServer();
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const { port } = srv.address();
  await new Promise((r) => srv.close(r));
  return port;
}

function start(cmd, args, opts) {
  const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], ...opts });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  child.output = () => out;
  children.push(child);
  return child;
}

async function waitFor(url, what, child) {
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw new Error(`${what} exited early:\n${child.output()}`);
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`${what} did not become ready:\n${child.output()}`);
}

async function main() {
  tmp = mkdtempSync(join(tmpdir(), "ui-smoke-"));
  const [gwPort, webPort] = [await freePort(), await freePort()];

  const gateway = start("node", [join(root, "apps/gateway/dist/main.js")], {
    env: {
      ...process.env,
      PORT: String(gwPort),
      GATEWAY_TOKEN: TOKEN,
      PROVIDER_ENC_KEY: randomBytes(32).toString("base64"),
      DATABASE_PATH: join(tmp, "gateway.db"),
      SANDBOX_DRIVER: "local",
      LOCAL_SANDBOX_DIR: join(tmp, "sandboxes"),
      ACP_AGENT_CMD: `node ${join(root, "apps/gateway/tests/fixtures/fake-acp-agent.mts")}`,
    },
  });
  await waitFor(`http://127.0.0.1:${gwPort}/api/health`, "gateway", gateway);

  const web = start(
    join(root, "node_modules/.bin/vp"),
    ["dev", "--port", String(webPort), "--strictPort"],
    {
      cwd: join(root, "apps/web"),
      env: { ...process.env, GATEWAY_URL: `http://127.0.0.1:${gwPort}` },
    },
  );
  const base = `http://localhost:${webPort}`;
  await waitFor(`${base}/api/health`, "web dev server", web);
  log(`gateway :${gwPort}, web :${webPort}`);

  const browser = await chromium.launch({
    headless: !process.env.HEADED,
    ...(process.env.CHROME_PATH
      ? { executablePath: process.env.CHROME_PATH }
      : { channel: "chrome" }),
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const pageErrors = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    const composer = page.getByPlaceholder(/Message the agent|The agent is working/);

    // Token gate
    await page.goto(base);
    await page.getByLabel("Gateway token").fill("wrong");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByText("That token was rejected.").waitFor();
    await page.getByLabel("Gateway token").fill(TOKEN);
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByText("Create a session to start").waitFor();
    log("token gate: wrong token rejected, right token accepted");

    // Provider: "New" with no provider opens settings; the key must be masked afterwards
    await page.getByRole("button", { name: "New" }).click();
    await page.getByRole("dialog").waitFor();
    await page.getByLabel("API key").fill("sk-0123456789abcdef");
    await page.getByRole("button", { name: "Save" }).click();
    const row = page.locator(".provider-list li").first();
    await row.getByText("sk-****cdef").waitFor();
    assert(
      !(await page.content()).includes("0123456789abcdef"),
      "plaintext API key leaked into the page",
    );
    await page.getByRole("dialog").getByRole("button", { name: "×" }).click();
    log("provider saved, key masked");

    // A turn: thought, tool call (write -> diff), reply
    await page.getByRole("button", { name: "New" }).click();
    await composer.waitFor();
    await composer.fill("hello e2e");
    await page.keyboard.press("Enter");
    await page
      .locator(".bubble.agent", { hasText: "echo: hello e2e" })
      .waitFor({ timeout: 30_000 });
    await page.locator(".turn-footer.pulse").waitFor({ state: "detached" });
    const toolBar = page.locator(".chat .tool-bar").first();
    assert((await toolBar.innerText()).includes("write /workspace/out.txt"), "tool bar summary");
    await toolBar.click();
    const diff = page.locator(".tool-body .diff");
    await diff.waitFor();
    assert(
      (await diff.innerText()).includes("hello e2e"),
      "inspector diff shows the written content",
    );
    assert((await diff.locator(".add").count()) > 0, "diff has added lines");
    log("turn rendered: reply, tool bar, inspector diff");

    // Cancel a running turn
    await composer.fill("slow task");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Stop" }).waitFor({ timeout: 30_000 });
    await page.getByRole("button", { name: "Stop" }).click();
    await page.getByText("Stopped.").waitFor({ timeout: 15_000 });
    await page.getByRole("button", { name: "Send" }).waitFor();
    log("stop button cancels a running turn");

    // Reload: everything replays from the event log
    await page.reload();
    await page.locator(".turn").nth(1).waitFor();
    assert((await page.locator(".turn").count()) === 2, "both turns replayed after reload");
    assert(
      (await page.locator(".bubble.agent", { hasText: "echo: hello e2e" }).count()) === 1,
      "reply replayed",
    );
    assert((await page.getByText("Stopped.").count()) === 1, "cancelled turn replayed");
    log("reload replays history");

    // Delete the session
    page.once("dialog", (d) => d.accept());
    await page.getByTitle("Delete session and its sandbox").click();
    await page.getByText("No sessions yet.").waitFor();
    log("session deleted");

    assert(pageErrors.length === 0, `uncaught page errors:\n${pageErrors.join("\n")}`);
  } finally {
    await browser.close();
  }
}

try {
  await main();
  console.log("UI smoke test passed");
} catch (err) {
  console.error(`UI smoke test FAILED: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
} finally {
  for (const c of children) c.kill("SIGTERM");
  await new Promise((r) => setTimeout(r, 500));
  for (const c of children) if (c.exitCode === null) c.kill("SIGKILL");
  if (tmp) rmSync(tmp, { recursive: true, force: true });
}
