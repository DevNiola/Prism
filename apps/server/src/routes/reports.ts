import type { FastifyInstance } from "fastify";
import { createHash } from "node:crypto";
import { renderReportMarkdown, reportMarkdownChecksum } from "../reports/markdown";
import type { DiagnosticReport } from "../reports/types";
import { reportQueue } from "../workers/queue";
import { mapReportJobState } from "../reports/job-state";
import { defaultRateLimiter } from "../middleware/rate-limiter";
import { errorEnvelope } from "../middleware/error-handler";

interface RenderBody {
  report?: DiagnosticReport;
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

/** Upper bound protecting the renderer from oversized payloads. */
const MAX_REPORT_JSON_LENGTH = 2_000_000;

function parseRenderBody(
  body: RenderBody | undefined,
): { ok: true; parsed: ParsedRenderBody } | { ok: false; reason: string } {
  const report = body?.report;
  if (!report || typeof report !== "object") {
    return { ok: false, reason: "Missing required field: report" };
  }
  if (typeof report.error_code !== "number") {
    return { ok: false, reason: "report.error_code must be a number" };
  }
  if (typeof report.summary !== "string") {
    return { ok: false, reason: "report.summary must be a string" };
  }
  return {
    ok: true,
    parsed: {
      report,
      txHash: typeof body?.tx_hash === "string" ? body.tx_hash : undefined,
      network: typeof body?.network === "string" ? body.network : undefined,
    },
  };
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
      const parsedBody = parseRenderBody(request.body);
      if (!parsedBody.ok) {
        return reply
          .status(400)
          .send(errorEnvelope("VALIDATION_ERROR", parsedBody.reason));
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
        .header("Content-Type", "application/json; charset=utf-8")
        .send({
          format: "markdown",
          template_version: "report-md-v1",
          checksum: reportMarkdownChecksum(markdown),
          report_sha256: createHash("sha256").update(serialized).digest("hex"),
          markdown,
        });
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
      const parsedBody = parseRenderBody(request.body);
      if (!parsedBody.ok) {
        return reply
          .status(400)
          .send(errorEnvelope("VALIDATION_ERROR", parsedBody.reason));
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
        poll: `/api/reports/jobs/${job.id}`,
      });
    },
  );

  /**
   * GET /reports/jobs/:jobId
   *
   * Reports the PDF job lifecycle (queued | running | done | failed) and, for
   * completed jobs, the deterministic markdown plus the rendered PDF bytes.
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
        result: status === "done" ? job.returnvalue ?? null : null,
        failed_reason: status === "failed" ? job.failedReason ?? null : null,
      };
    },
  );
}
