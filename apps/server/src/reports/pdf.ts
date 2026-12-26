import { config } from "../config";
import { logger } from "../logger";

/**
 * Headless PDF rendering stage.
 *
 * Markdown is rendered synchronously and deterministically; producing PDF is
 * the asynchronous stage delegated to a headless renderer (any Gotenberg-style
 * HTTP endpoint that accepts an HTML document and returns `application/pdf`).
 *
 * The renderer URL is injectable so tests can drive the failure path with a
 * fault-injecting stub instead of a real browser.
 */

export interface PdfRenderResult {
  /** Base64-encoded PDF bytes, or null when no renderer is configured. */
  pdf_base64: string | null;
  /** Why the PDF bytes are absent. */
  pdf_status: "rendered" | "renderer_unavailable" | "renderer_failed";
  /** Renderer endpoint that was used (empty when unconfigured). */
  renderer_url: string;
}

/** Minimal, print-friendly HTML wrapper around the rendered Markdown body. */
export function markdownToHtmlDocument(markdown: string): string {
  const escaped = markdown
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Prism diagnostic report</title>
    <style>
      body { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; margin: 32px; }
      pre { white-space: pre-wrap; word-break: break-word; }
    </style>
  </head>
  <body><pre>${escaped}</pre></body>
</html>`;
}

export type PdfFetcher = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; arrayBuffer(): Promise<ArrayBuffer> }>;

/**
 * Render deterministic Markdown into PDF bytes via the configured headless
 * renderer. Throws when the renderer is configured but fails, so the queue job
 * lands in the observable `failed` state rather than silently degrading.
 */
export async function renderMarkdownPdf(
  markdown: string,
  fetchImpl: PdfFetcher = fetch as unknown as PdfFetcher,
): Promise<PdfRenderResult> {
  const rendererUrl = config.reportPdf.rendererUrl;
  const timeoutMs = config.reportPdf.timeoutMs;

  if (!rendererUrl) {
    logger.warn(
      "Report PDF renderer is not configured; returning markdown-only job result",
      { renderer_url: "" },
    );
    return {
      pdf_base64: null,
      pdf_status: "renderer_unavailable",
      renderer_url: "",
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(rendererUrl, {
      method: "POST",
      headers: { "Content-Type": "text/html" },
      body: markdownToHtmlDocument(markdown),
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`PDF renderer returned HTTP ${response.status}`);
    }

    const buffer = await response.arrayBuffer();
    return {
      pdf_base64: Buffer.from(buffer).toString("base64"),
      pdf_status: "rendered",
      renderer_url: rendererUrl,
    };
  } catch (error) {
    logger.error("Report PDF rendering failed", { error: String(error) });
    throw error instanceof Error ? error : new Error(String(error));
  } finally {
    clearTimeout(timer);
  }
}
