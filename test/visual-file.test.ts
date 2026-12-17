import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config.js";
import { assertVisualFile, MAX_VISUAL_FILE_BYTES, renderVisualFileHtml } from "../src/visual-file.js";
import { fakeMp3, GOOD_SCRIPT } from "./helpers.js";

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

const ROOT = join(import.meta.dirname, "..");

const until = async (fn: () => boolean, ms = 30_000): Promise<boolean> => {
  const t = Date.now();
  while (Date.now() - t < ms) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
};

async function startTrackingProvider(): Promise<{ server: Server; url: string; systemPrompts: string[] }> {
  const systemPrompts: string[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      if (req.url === "/v1/chat/completions") {
        const sys = (JSON.parse(body).messages?.[0]?.content as string) ?? "";
        systemPrompts.push(sys);
        const content = sys.startsWith("You design small visual explanations") || sys.startsWith("You are a visual explanation designer")
          ? JSON.stringify({ no_image: true })
          : JSON.stringify({
              title: "Fake title",
              script: GOOD_SCRIPT,
              mermaid: "flowchart LR\n  A[Bug] --> B[Fix]",
              evidence: "",
            });
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ choices: [{ message: { content } }] }));
      } else if (req.url === "/v1/audio/speech") {
        res.setHeader("content-type", "audio/mpeg");
        res.end(fakeMp3(60));
      } else {
        res.statusCode = 404;
        res.end();
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, systemPrompts };
}

describe("visual-file helpers and config", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "earshot-vf-unit-"));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("assertVisualFile accepts a valid PNG and rejects missing, unsupported, empty, or oversized files", () => {
    const png = join(dir, "sample.png");
    writeFileSync(png, TINY_PNG);
    expect(assertVisualFile(png)).toEqual({
      path: png,
      ext: ".png",
      mime: "image/png",
      bytes: TINY_PNG.length,
    });

    const txt = join(dir, "notes.txt");
    writeFileSync(txt, "hello");
    expect(() => assertVisualFile(txt)).toThrow(/unsupported visual file extension/i);

    const missing = join(dir, "missing.png");
    expect(() => assertVisualFile(missing)).toThrow(/not found/i);

    const empty = join(dir, "empty.png");
    writeFileSync(empty, Buffer.alloc(0));
    expect(() => assertVisualFile(empty)).toThrow(/empty/i);

    const big = join(dir, "big.png");
    writeFileSync(big, Buffer.alloc(MAX_VISUAL_FILE_BYTES + 1));
    expect(() => assertVisualFile(big)).toThrow(/exceeds/i);
  });

  it("renderVisualFileHtml uses warm light paper, escapes title and src, and omits dark mode and scripts", () => {
    const html = renderVisualFileHtml('earshot-1-visual.png', 'Cutaway <script>"test"</script>');
    expect(html).toContain("#F7F5EF");
    expect(html).toContain("#181818");
    expect(html).toContain("max-width:100%;height:auto;display:block;border-radius:12px");
    expect(html).toContain("&lt;script&gt;&quot;test&quot;&lt;/script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).not.toMatch(/prefers-color-scheme|dark/i);
  });

  it("loadConfig accepts visuals.mode visual-studio and legacy and rejects invalid values", () => {
    const vsPath = join(dir, "vs.yaml");
    writeFileSync(vsPath, "visuals:\n  mode: visual-studio\n");
    expect(loadConfig(vsPath).visuals.mode).toBe("visual-studio");

    const legPath = join(dir, "legacy.yaml");
    writeFileSync(legPath, "visuals:\n  mode: legacy\n");
    expect(loadConfig(legPath).visuals.mode).toBe("legacy");

    const badPath = join(dir, "bad.yaml");
    writeFileSync(badPath, "visuals:\n  mode: futuristic\n");
    expect(() => loadConfig(badPath)).toThrow(ConfigError);
  });
});

describe("earshot run --visual-file and visuals.mode: visual-studio", () => {
  let home: string;
  let pngPath: string;
  const servers: Server[] = [];
  const dirs: string[] = [];

  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), "earshot-vf-e2e-"));
    pngPath = join(home, "diagram.png");
    writeFileSync(pngPath, TINY_PNG);
  });

  afterAll(() => {
    servers.forEach((s) => s.close());
    for (const d of [home, ...dirs]) rmSync(d, { recursive: true, force: true });
  });

  async function runCli(
    args: string[],
    opts: { mode?: "visual-studio" | "legacy"; port: number; reply?: string; scratch?: string },
  ) {
    const p = await startTrackingProvider();
    servers.push(p.server);
    const cfgPath = join(home, `cfg-${opts.port}.yaml`);
    const visualsBlock = opts.mode ? `visuals:\n  mode: ${opts.mode}\n` : "";
    writeFileSync(
      cfgPath,
      `llm:\n  type: openai-compatible\n  base_url: ${p.url}\n  model: fake\ntts:\n  base_url: ${p.url}\nserve:\n  mode: loopback\n  port: ${opts.port}\n${visualsBlock}`,
    );
    const scratch = opts.scratch ?? mkdtempSync(join(tmpdir(), "earshot-vf-scratch-"));
    if (!opts.scratch) dirs.push(scratch);
    const env: NodeJS.ProcessEnv = { ...process.env, EARSHOT_HOME: home, ORCA_CHAT_SCRATCH_DIR: scratch };
    for (const k of ["NODE_USE_ENV_PROXY", "HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY", "all_proxy"]) delete env[k];
    const res = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn("npx", ["tsx", "src/cli.ts", "run", "--config", cfgPath, ...args], { env, cwd: ROOT });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => (stdout += d));
      child.stderr.on("data", (d) => (stderr += d));
      child.on("close", (status) => resolve({ status, stdout, stderr }));
      child.stdin.end(opts.reply ?? "Root cause: cache key missed tenant prefix.\n\nFix: included tenant id in cache key and verified 42 tests.");
    });
    const lines = res.stdout.trim().split("\n").filter(Boolean);
    const match = lines[0] ? /earshot-([A-Za-z0-9]+)-player/.exec(lines[0]) : null;
    const id = match?.[1] ?? "";
    return {
      ...res,
      lines,
      id,
      scratch,
      bundle: id ? join(home, "briefs", id) : "",
      provider: p,
    };
  }

  it("--format auto --visual-file <png> in Orca attaches image, writes bundle explain.html, and never calls buildExplain", async () => {
    const r = await runCli(["--format", "auto", "--visual-file", pngPath], { port: 17821 });
    expect(r.status).toBe(0);
    expect(r.lines).toHaveLength(3);
    expect(r.lines[0]).toBe(`::orca-visual{file="earshot-${r.id}-player.html" title="Listen"}`);
    expect(r.lines[1]).toBe(`::orca-visual{file="earshot-${r.id}-explain.html" title="Explain"}`);
    expect(r.lines[2]).toMatch(/^\[Listen\]\(/);

    const orcaImg = join(r.scratch, `earshot-${r.id}-visual.png`);
    const orcaExplain = join(r.scratch, `earshot-${r.id}-explain.html`);
    expect(existsSync(orcaImg)).toBe(true);
    expect(readFileSync(orcaImg)).toEqual(TINY_PNG);
    expect(existsSync(orcaExplain)).toBe(true);
    expect(readFileSync(orcaExplain, "utf8")).toContain(`<img src="earshot-${r.id}-visual.png"`);

    const bundleExplain = join(r.bundle, "explain.html");
    expect(existsSync(bundleExplain)).toBe(true);
    expect(readFileSync(bundleExplain, "utf8")).toContain(`data:image/png;base64,${TINY_PNG.toString("base64")}`);

    expect(
      await until(() => {
        const metaPath = join(r.bundle, "meta.json");
        return existsSync(metaPath) && JSON.parse(readFileSync(metaPath, "utf8")).status === "ready";
      }),
    ).toBe(true);
    expect(await until(() => readFileSync(join(r.scratch, `earshot-${r.id}-player.html`), "utf8").includes("decodeAudioData"))).toBe(true);

    expect(readFileSync(orcaExplain, "utf8")).not.toContain("WHAT CHANGED");
    expect(readFileSync(bundleExplain, "utf8")).not.toContain("WHAT CHANGED");
    expect(readFileSync(join(r.bundle, "card.html"), "utf8")).toContain("/explain.html");
    expect(r.provider.systemPrompts.some((s) => /visual explanation/i.test(s))).toBe(false);
    const meta = JSON.parse(readFileSync(join(r.bundle, "meta.json"), "utf8"));
    expect(meta.stages.map((s: { name: string }) => s.name)).not.toContain("explain");
  }, 60_000);

  it("--visual-file /no/such/file.png exits 2 with stderr error", async () => {
    const missing = join(home, "no-such-file.png");
    const r = await runCli(["--format", "auto", "--visual-file", missing], { port: 17822 });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/visual file not found/i);
    expect(r.stdout).toBe("");
  }, 30_000);

  it("visuals.mode: visual-studio WITHOUT --visual-file (even with --visual) prints 2 lines and writes no explain.html", async () => {
    const longReply = `Retries now stop at five.\n\n**Root cause:** counter reset on every 5xx.\n\n**Fix:** keep counter value and move to dead letter after five tries.\n\n${"Details about the worker retry handler. ".repeat(20)}`;
    const r = await runCli(["--format", "auto", "--visual"], { mode: "visual-studio", port: 17823, reply: longReply });
    expect(r.status).toBe(0);
    expect(r.lines).toHaveLength(2);
    expect(r.lines[0]).toBe(`::orca-visual{file="earshot-${r.id}-player.html" title="Listen"}`);
    expect(r.lines[1]).toMatch(/^\[Listen\]\(/);

    expect(
      await until(() => {
        const metaPath = join(r.bundle, "meta.json");
        return existsSync(metaPath) && JSON.parse(readFileSync(metaPath, "utf8")).status === "ready";
      }),
    ).toBe(true);
    expect(readdirSync(r.scratch).filter((f) => f.includes("-explain"))).toEqual([]);
    expect(existsSync(join(r.bundle, "explain.html"))).toBe(false);
    expect(r.provider.systemPrompts.some((s) => /visual explanation/i.test(s))).toBe(false);
  }, 60_000);

  it("visuals.mode: visual-studio WITH --visual-file <png> prints 3 lines and attaches the image", async () => {
    const r = await runCli(["--format", "auto", "--visual-file", pngPath], { mode: "visual-studio", port: 17824 });
    expect(r.status).toBe(0);
    expect(r.lines).toHaveLength(3);
    expect(r.lines[0]).toBe(`::orca-visual{file="earshot-${r.id}-player.html" title="Listen"}`);
    expect(r.lines[1]).toBe(`::orca-visual{file="earshot-${r.id}-explain.html" title="Explain"}`);
    expect(r.lines[2]).toMatch(/^\[Listen\]\(/);
    expect(existsSync(join(r.scratch, `earshot-${r.id}-visual.png`))).toBe(true);
    expect(readFileSync(join(r.scratch, `earshot-${r.id}-explain.html`), "utf8")).toContain(`<img src="earshot-${r.id}-visual.png"`);
    expect(existsSync(join(r.bundle, "explain.html"))).toBe(true);
    expect(
      await until(() => {
        const metaPath = join(r.bundle, "meta.json");
        return existsSync(metaPath) && JSON.parse(readFileSync(metaPath, "utf8")).status === "ready";
      }),
    ).toBe(true);
    expect(r.provider.systemPrompts.some((s) => /visual explanation/i.test(s))).toBe(false);
  }, 60_000);

  it("blocking --format orca --visual-file <png> keeps the local visual file instead of overwriting with base64", async () => {
    const scratch = mkdtempSync(join(tmpdir(), "earshot-vf-blocking-"));
    dirs.push(scratch);
    mkdirSync(scratch, { recursive: true });
    const r = await runCli(["--format", "orca", "--visual-file", pngPath, "--title", "Cache Fix"], {
      mode: "visual-studio",
      port: 17825,
      scratch,
    });
    expect(r.status).toBe(0);
    expect(r.lines).toHaveLength(3);
    expect(r.lines[1]).toBe(`::orca-visual{file="earshot-${r.id}-explain.html" title="Cache Fix"}`);
    const orcaExplainHtml = readFileSync(join(scratch, `earshot-${r.id}-explain.html`), "utf8");
    expect(orcaExplainHtml).toContain(`<img src="earshot-${r.id}-visual.png"`);
    expect(orcaExplainHtml).not.toContain("data:image/png;base64,");
    expect(readFileSync(join(r.bundle, "explain.html"), "utf8")).toContain("data:image/png;base64,");
    expect(r.provider.systemPrompts.some((s) => /visual explanation/i.test(s))).toBe(false);
  }, 60_000);
});
