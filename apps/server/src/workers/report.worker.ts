import { Worker } from "bullmq";
import { createHash } from "node:crypto";
import { config } from "../config";
import { logger } from "../logger";
import { renderReportMarkdown } from "../reports/markdown";
import { renderMarkdownPdf } from "../reports/pdf";
import type { DiagnosticReport } from "../reports/types";
import { setCache } from "../cache/manager";
import { mapReportJobState } from "../reports/job-state";

export interface ReportRenderJobData {
  report: DiagnosticReport;
  txHash?: string;
  network?: string;
}

export interface ReportRenderJobResult {
  markdown: string;
  markdown_checksum: string;
  pdf_base64: string | null;
  pdf_status: "rendered" | "renderer_unavailable" | "renderer_failed";
  renderer_url: string;
}

export { mapReportJobState };

export const reportRenderWorker = new Worker<ReportRenderJobData, ReportRenderJobResult>(
  "report-render",
  async (job) => {
    const { report, txHash, network } = job.data;

    logger.info("Rendering diagnostic report", {
      job_id: job.id,
      tx_hash: txHash ?? report.transaction_context?.tx_hash ?? null,
    });

    await job.updateProgress(10);

    const markdown = renderReportMarkdown(report, { txHash, network });
    const markdownChecksum = createHash("sha256").update(markdown).digest("hex");

    // Cache the deterministic markdown document so identical reports can be
    // served without re-rendering.
    await setCache(
      "decode",
      `report:${markdownChecksum.slice(0, 32)}`,
      markdown,
    );

    await job.updateProgress(40);

    const pdf = await renderMarkdownPdf(markdown);

    await job.updateProgress(90);

    logger.info("Diagnostic report rendered", {
      job_id: job.id,
      pdf_status: pdf.pdf_status,
      markdown_bytes: markdown.length,
    });

    return {
      markdown,
      markdown_checksum: markdownChecksum.slice(0, 16),
      pdf_base64: pdf.pdf_base64,
      pdf_status: pdf.pdf_status,
      renderer_url: pdf.renderer_url,
    };
  },
  { connection: { url: config.redisUrl } },
);

/**
 * Graceful shutdown for the report rendering worker, mirroring the replay
 * worker's drain-then-close behaviour.
 */
export async function shutdownReportWorker(
  timeoutMs: number = config.gracefulShutdownTimeoutMs || 30_000,
): Promise<{ closed: boolean }> {
  const closePromise = reportRenderWorker.close();
  const timeoutPromise = new Promise<never>((_, reject) => {
    setTimeout(
      () => reject(new Error(`Report worker shutdown timed out after ${timeoutMs}ms`)),
      timeoutMs,
    );
  });

  try {
    await Promise.race([closePromise, timeoutPromise]);
  } catch (err) {
    logger.warn("Report worker close timed out or failed", { error: String(err) });
  }

  return { closed: true };
}

export default reportRenderWorker;
