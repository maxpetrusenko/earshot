import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { readMeta, writeBrief, writeFileInBundle } from "./bundle.js";
import { escapeHtml, writeOrcaPage } from "./orca.js";

export const MAX_VISUAL_FILE_BYTES = 8 * 1024 * 1024;

export const VISUAL_FILE_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

export interface VisualFileInfo {
  path: string;
  ext: string;
  mime: string;
  bytes: number;
}

/** Validate a user- or skill-supplied visual still before attaching it to a brief. */
export function assertVisualFile(filePath: string): VisualFileInfo {
  if (!filePath.trim()) throw new Error("visual file path is empty");
  const resolved = resolve(filePath);
  let st;
  try {
    st = statSync(resolved);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    throw new Error(code === "ENOENT" ? `visual file not found: ${resolved}` : `cannot read visual file ${resolved}: ${(e as Error).message}`);
  }
  if (!st.isFile()) throw new Error(`visual path is not a file: ${resolved}`);
  const ext = extname(resolved).toLowerCase();
  const mime = VISUAL_FILE_MIME[ext];
  if (!mime) {
    throw new Error(`unsupported visual file extension "${ext || "(none)"}" for ${resolved} (supported: ${Object.keys(VISUAL_FILE_MIME).join(", ")})`);
  }
  if (st.size <= 0) throw new Error(`visual file is empty: ${resolved}`);
  if (st.size > MAX_VISUAL_FILE_BYTES) {
    throw new Error(`visual file exceeds ${MAX_VISUAL_FILE_BYTES} bytes (${st.size} bytes): ${resolved}`);
  }
  return { path: resolved, ext, mime, bytes: st.size };
}

/** Minimal standalone HTML displaying a pre-rendered image on warm light paper. */
export function renderVisualFileHtml(imgSrc: string, title?: string): string {
  const cleanTitle = title?.trim() ?? "";
  const docTitle = escapeHtml(cleanTitle || "Explain");
  const alt = escapeHtml(cleanTitle || "Visual explanation");
  const heading = cleanTitle ? `<h1>${escapeHtml(cleanTitle)}</h1>` : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<title>${docTitle}</title>
<style>
html,body{margin:0;padding:0;background:#F7F5EF;color:#181818;font-family:system-ui,-apple-system,sans-serif}
main{box-sizing:border-box;padding:16px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px}
h1{margin:0;font-size:18px;font-weight:600;line-height:1.3;text-align:center}
img{max-width:100%;height:auto;display:block;border-radius:12px}
</style>
</head>
<body>
<main>${heading}<img src="${escapeHtml(imgSrc)}" alt="${alt}"></main>
</body>
</html>
`;
}

function bundleDataUri(info: VisualFileInfo, raw: Buffer, id: string): string {
  let embedBuf = raw;
  let embedMime = info.mime;
  if (info.ext === ".png" && raw.length > 1_500_000 && process.platform === "darwin" && existsSync("/usr/bin/sips")) {
    const tmpJpg = join(tmpdir(), `earshot-sips-${id}-${process.pid}-${Date.now()}.jpg`);
    try {
      execFileSync("/usr/bin/sips", ["-s", "format", "jpeg", "-s", "formatOptions", "82", info.path, "--out", tmpJpg], { stdio: "ignore" });
      const jpg = readFileSync(tmpJpg);
      if (jpg.length > 0 && jpg.length < raw.length) {
        embedBuf = jpg;
        embedMime = "image/jpeg";
      }
    } catch {
      /* fall back to raw PNG bytes */
    } finally {
      rmSync(tmpJpg, { force: true });
    }
  }
  return `data:${embedMime};base64,${embedBuf.toString("base64")}`;
}

/**
 * Attach a pre-rendered image as the brief's Explain page (`explain.html` in the bundle, plus
 * `earshot-<id>-visual.<ext>` and `earshot-<id>-explain.html` in `orcaDir` when provided).
 */
export function attachVisualFile(
  id: string,
  srcPath: string,
  opts?: { orcaDir?: string; title?: string },
): { orcaFile?: string; orcaImage?: string; bundleFile: string } {
  const info = assertVisualFile(srcPath);
  const raw = readFileSync(info.path);
  const bundleFile = "explain.html";
  writeFileInBundle(id, bundleFile, renderVisualFileHtml(bundleDataUri(info, raw, id), opts?.title));
  const meta = readMeta(id);
  if (meta?.status === "pending") writeBrief(meta, null);
  if (!opts?.orcaDir) return { bundleFile };
  const orcaImage = `earshot-${id}-visual${info.ext}`;
  const tmpImg = join(opts.orcaDir, `.${orcaImage}.${process.pid}.tmp`);
  try {
    writeFileSync(tmpImg, raw, { mode: 0o600 });
    renameSync(tmpImg, join(opts.orcaDir, orcaImage));
  } catch (e) {
    rmSync(tmpImg, { force: true });
    throw e;
  }
  const orcaFile = writeOrcaPage(opts.orcaDir, id, renderVisualFileHtml(orcaImage, opts.title), "explain");
  return { orcaFile, orcaImage, bundleFile };
}
