import { registry } from "./registry";

// ---------------------------------------------------------------------------
// Queue metrics — depth and job lifecycle
// ---------------------------------------------------------------------------
export const queueDepth = {
  replay: registry.gauge(
    "grat_queue_depth",
    "Number of pending jobs in the queue",
    { queue: "replay", class: "default" },
  ),
};

export const jobDuration = registry.histogram(
  "grat_job_duration_ms",
  "Job processing duration in milliseconds",
  [10, 50, 100, 250, 500, 1000, 2500, 5000, 10000],
);

export const jobsCompleted = registry.counter(
  "grat_jobs_completed_total",
  "Total number of successfully completed jobs",
);

export const jobsFailed = {
  worker: registry.counter(
    "grat_jobs_failed_total",
    "Total number of failed jobs by stage",
    { stage: "worker" },
  ),
  ai: registry.counter(
    "grat_jobs_failed_total",
    "Total number of failed jobs by stage",
    { stage: "ai" },
  ),
  replay: registry.counter(
    "grat_jobs_failed_total",
    "Total number of failed jobs by stage",
    { stage: "replay" },
  ),
};

// ---------------------------------------------------------------------------
// WebSocket metrics
// ---------------------------------------------------------------------------
export const wsConnections = registry.gauge(
  "grat_ws_active_connections",
  "Number of currently active WebSocket connections",
);

export const wsFramesEmitted = registry.counter(
  "grat_ws_frames_emitted_total",
  "Total number of WebSocket frames emitted to clients",
);

export const wsReconnects = registry.counter(
  "grat_ws_reconnects_total",
  "Total number of WebSocket reconnections",
);

// ---------------------------------------------------------------------------
// Re-export registry for the route handler and tests
// ---------------------------------------------------------------------------
export { registry };
