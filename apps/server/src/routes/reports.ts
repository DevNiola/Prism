import type { FastifyInstance } from "fastify";
import { createHash } from "node:crypto";
import { renderReportMarkdown, reportMarkdownChecksum } from "../reports/markdown";
import type { DiagnosticReport } from "../reports/types";
import { replayQueue, reportQueue } from "../workers/queue";
import { mapReportJobState } from "../reports/job-state";
import { defaultRateLimiter } from "../middleware/rate-limiter";
import { errorEnvelope } from "../middleware/error-handler";

interface RenderBody {
  report?: DiagnosticReport;
  job_id?: string;
  tx_hash?: string;
  network?: string;
}

interface JobParams {
  jobId: string;
}

interface ParsedRenderBody {
  report: DiagnosticReport;
  txHash?: string;
  network?: string;
}

type ReportResolution =
  | { ok: true; parsed: ParsedRenderBody }
  | { ok: false; statusCode: 400 | 404 | 409; reason: string };

/** Upper bound protecting the renderer from oversized payloads. */
const MAX_REPORT_JSON_LENGTH = 2_000_000;

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function isDiagnosticReport(value: unknown): value is DiagnosticReport {
  const report = asRecord(value);
  return (
    report !== null &&
    typeof report.error_code === "number" &&
    typeof report.summary === "string"
  );
}

async function resolveReportBody(
  body: RenderBody | undefined,
): Promise<ReportResolution> {
  const hasReport = body?.report !== undefined;
  const hasJobId =
    typeof body?.job_id === "string" && body.job_id.trim().length > 0;
  if (!body || hasReport === hasJobId) {
    return {
      ok: false,
      statusCode: 400,
      reason: "Provide exactly one of report or job_id.",
    };
  }

  if (hasReport) {
    if (!isDiagnosticReport(body?.report)) {
      return {
        ok: false,
        statusCode: 400,
        reason: "report must contain numeric error_code and string summary fields.",
      };
    }
    return {
      ok: true,
      parsed: {
        report: body.report,
        txHash: typeof body.tx_hash === "string" ? body.tx_hash : undefined,
        network: typeof body.network === "string" ? body.network : undefined,
      },
    };
  }

  const jobId = body.job_id?.trim();
  if (!jobId) {
    return {
      ok: false,
      statusCode: 400,
      reason: "job_id must be a non-empty string.",
    };
  }
  const job = await replayQueue.getJob(jobId);
  if (!job) {
    return {
      ok: false,
      statusCode: 404,
      reason: `Replay job '${jobId}' was not found.`,
    };
  }

  const state = await job.getState();
  if (state !== "completed") {
    return {
      ok: false,
      statusCode: 409,
      reason: `Replay job '${jobId}' is not complete (state: ${state}).`,
    };
  }

  const result = asRecord(job.returnvalue);
  const jobData = asRecord(job.data);
  const report = isDiagnosticReport(result?.report)
    ? result.report
    : isDiagnosticReport(jobData?.report)
    ? jobData.report
    : null;
  if (!report) {
    return {
      ok: false,
      statusCode: 409,
      reason: `Replay job '${jobId}' completed without a DiagnosticReport.`,
    };
  }

  return {
    ok: true,
    parsed: {
      report,
      txHash:
        typeof body?.tx_hash === "string"
          ? body.tx_hash
          : typeof jobData?.txHash === "string"
          ? jobData.txHash
          : undefined,
      network:
        typeof body?.network === "string"
          ? body.network
          : typeof jobData?.network === "string"
          ? jobData.network
          : undefined,
    },
  };
}

function publicReportJobResult(
  result: unknown,
  jobId: string,
  apiPrefix: string,
): Record<string, unknown> | null {
  const value = asRecord(result);
  if (!value) return null;
  return {
    markdown: value.markdown,
    markdown_checksum: value.markdown_checksum,
    pdf_status: value.pdf_status,
    pdf_url:
      value.pdf_status === "rendered"
        ? `${apiPrefix}/reports/jobs/${jobId}/pdf`
        : null,
  };
}

function apiPrefixFromUrl(url: string): string {
  const path = url.split("?")[0] ?? "";
  return /^\/api\/v\d+(?=\/|$)/.exec(path)?.[0] ?? "/api";
}

export async function reportRoutes(app: FastifyInstance) {
  /**
   * POST /reports/render
   *
   * Renders a stored DiagnosticReport to deterministic Markdown. The response
   * includes a content checksum clients can compare across runs.
   */
  app.post<{ Body: RenderBody }>(
    "/reports/render",
    { preHandler: [defaultRateLimiter] },
    async (request, reply) => {
      const parsedBody = await resolveReportBody(request.body);
      if (!parsedBody.ok) {
        const code =
          parsedBody.statusCode === 404
            ? "NOT_FOUND"
            : parsedBody.statusCode === 409
            ? "REPORT_NOT_READY"
            : "VALIDATION_ERROR";
        return reply
          .status(parsedBody.statusCode)
          .send(errorEnvelope(code, parsedBody.reason));
      }
      const { report, txHash, network } = parsedBody.parsed;

      const serialized = JSON.stringify(report);
      if (serialized.length > MAX_REPORT_JSON_LENGTH) {
        return reply.status(413).send(
          errorEnvelope(
            "PAYLOAD_TOO_LARGE",
            `Report exceeds the ${MAX_REPORT_JSON_LENGTH}-character limit.`,
          ),
        );
      }

      const markdown = renderReportMarkdown(report, {
        txHash,
        network,
      });

      return reply
        .header("Content-Type", "text/markdown; charset=utf-8")
        .header(
          "Content-Disposition",
          'attachment; filename="prism-diagnostic-report.md"',
        )
        .header("X-Report-Template-Version", "report-md-v1")
        .header("X-Report-Checksum", reportMarkdownChecksum(markdown))
        .header(
          "X-Report-SHA256",
          createHash("sha256").update(serialized).digest("hex"),
        )
        .send(markdown);
    },
  );

  /**
   * POST /reports/pdf
   *
   * Enqueues the asynchronous PDF rendering stage and returns a job id the
   * client can poll on GET /reports/jobs/:jobId.
   */
  app.post<{ Body: RenderBody }>(
    "/reports/pdf",
    { preHandler: [defaultRateLimiter] },
    async (request, reply) => {
      const parsedBody = await resolveReportBody(request.body);
      if (!parsedBody.ok) {
        const code =
          parsedBody.statusCode === 404
            ? "NOT_FOUND"
            : parsedBody.statusCode === 409
            ? "REPORT_NOT_READY"
            : "VALIDATION_ERROR";
        return reply
          .status(parsedBody.statusCode)
          .send(errorEnvelope(code, parsedBody.reason));
      }
      const { report, txHash, network } = parsedBody.parsed;

      const serialized = JSON.stringify(report);
      if (serialized.length > MAX_REPORT_JSON_LENGTH) {
        return reply.status(413).send(
          errorEnvelope(
            "PAYLOAD_TOO_LARGE",
            `Report exceeds the ${MAX_REPORT_JSON_LENGTH}-character limit.`,
          ),
        );
      }

      const job = await reportQueue.add("report.pdf", {
        report,
        txHash,
        network,
      });

      return reply.status(202).send({
        jobId: job.id,
        status: "queued",
        poll: `${apiPrefixFromUrl(request.url)}/reports/jobs/${job.id}`,
        download: `${apiPrefixFromUrl(request.url)}/reports/jobs/${job.id}/pdf`,
      });
    },
  );

  /**
   * GET /reports/jobs/:jobId
   *
   * Reports the PDF job lifecycle (queued | running | done | failed) and, for
   * completed jobs, the deterministic markdown and PDF download URL.
   */
  app.get<{ Params: JobParams }>(
    "/reports/jobs/:jobId",
    { preHandler: [defaultRateLimiter] },
    async (request, reply) => {
      const { jobId } = request.params;

      const job = await reportQueue.getJob(jobId);
      if (!job) {
        return reply
          .status(404)
          .send(
            errorEnvelope(
              "NOT_FOUND",
              `Report job '${jobId}' not found. Start one with POST /reports/pdf.`,
            ),
          );
      }

      const state = await job.getState();
      const status = mapReportJobState(state);

      return {
        jobId: job.id,
        status,
        progress: typeof job.progress === "number" ? job.progress : null,
        result:
          status === "done"
            ? publicReportJobResult(
                job.returnvalue,
                job.id ?? jobId,
                apiPrefixFromUrl(request.url),
              )
            : null,
        failed_reason: status === "failed" ? job.failedReason ?? null : null,
      };
    },
  );

  app.get<{ Params: JobParams }>(
    "/reports/jobs/:jobId/pdf",
    { preHandler: [defaultRateLimiter] },
    async (request, reply) => {
      const { jobId } = request.params;
      const job = await reportQueue.getJob(jobId);
      if (!job) {
        return reply
          .status(404)
          .send(
            errorEnvelope(
              "NOT_FOUND",
              `Report job '${jobId}' not found. Start one with POST /reports/pdf.`,
            ),
          );
      }

      const state = await job.getState();
      if (state !== "completed") {
        const status = mapReportJobState(state);
        const reason =
          status === "failed"
            ? job.failedReason || "PDF rendering failed."
            : `PDF is not ready (status: ${status}).`;
        return reply
          .status(409)
          .send(errorEnvelope("REPORT_NOT_READY", reason));
      }

      const result = asRecord(job.returnvalue);
      if (result?.pdf_status === "renderer_unavailable") {
        return reply
          .status(503)
          .send(
            errorEnvelope(
              "PDF_RENDERER_UNAVAILABLE",
              "PDF rendering is not configured on this server.",
            ),
          );
      }
      if (
        result?.pdf_status !== "rendered" ||
        typeof result.pdf_base64 !== "string"
      ) {
        return reply
          .status(500)
          .send(
            errorEnvelope(
              "PDF_RESULT_INVALID",
              "The completed report job did not contain valid PDF output.",
            ),
          );
      }

      return reply
        .header("Content-Type", "application/pdf")
        .header(
          "Content-Disposition",
          'attachment; filename="prism-diagnostic-report.pdf"',
        )
        .send(Buffer.from(result.pdf_base64, "base64"));
    },
  );
}
