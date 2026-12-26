# Operational Metrics

All metrics are namespaced with the `grat_` prefix and exposed in Prometheus text format at `GET /metrics`.

## Scrape endpoints

```
GET /metrics          → Prometheus text format (Content-Type: text/plain; version=0.0.4)
GET /metrics/json     → JSON snapshot of all current values
```

## Queue metrics

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `grat_queue_depth` | gauge | `queue`, `class` | Current number of pending jobs per queue |
| `grat_job_duration_ms` | histogram | — | Job processing duration in ms |
| `grat_jobs_completed_total` | counter | — | Total successfully completed jobs |
| `grat_jobs_failed_total` | counter | `stage` | Total failed jobs, broken down by stage (`worker`, `ai`, `replay`) |

## WebSocket metrics

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `grat_ws_active_connections` | gauge | — | Number of currently open WebSocket connections |
| `grat_ws_frames_emitted_total` | counter | — | Total WebSocket frames sent to clients |
| `grat_ws_reconnects_total` | counter | — | Total number of WebSocket reconnection events |

## Example PromQL queries

```promql
# Queue backlog across all classes
sum(grat_queue_depth) by (queue)

# P95 job duration (last 5m)
histogram_quantile(0.95, rate(grat_job_duration_ms_bucket[5m]))

# Job failure rate by stage
rate(grat_jobs_failed_total[5m])

# Active WebSocket connections
grat_ws_active_connections

# Frame emission rate
rate(grat_ws_frames_emitted_total[1m])

# Reconnect rate (indicates instability)
rate(grat_ws_reconnects_total[5m])
```
