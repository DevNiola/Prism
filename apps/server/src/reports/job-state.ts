/**
 * Public lifecycle labels for asynchronous report rendering jobs.
 * BullMQ exposes queue-internal state names; clients observe the mapped labels.
 */
export type ReportJobStatus = "queued" | "running" | "done" | "failed";

/** Maps a BullMQ job state onto the public report-job lifecycle labels. */
export function mapReportJobState(state: string): ReportJobStatus {
  switch (state) {
    case "waiting":
    case "delayed":
    case "paused":
    case "waiting-children":
      return "queued";
    case "active":
      return "running";
    case "completed":
      return "done";
    case "failed":
      return "failed";
    default:
      throw new Error(`Unknown report job state: ${state}`);
  }
}
