use crate::error::GratResult;
use crate::replay::sandbox::{SandboxResult, TraceEventType};
use crate::types::trace::{BudgetEntry, DiffChangeType, ResourceProfile, StateDiff};
use std::collections::HashMap;

/// Maximum number of entries returned in each breakdown slice.
const TOP_N: usize = 20;

pub fn generate_profile(
    result: &SandboxResult,
    state_diff: &StateDiff,
) -> GratResult<ResourceProfile> {
    let mut total_write_bytes: u64 = 0;
    let mut total_read_bytes: u64 = 0;

    for entry in &state_diff.entries {
        match entry.change_type {
            DiffChangeType::Created => {
                if let Some(after) = &entry.after {
                    total_write_bytes += after.len() as u64 / 2;
                }
            }
            DiffChangeType::Updated => {
                if let Some(after) = &entry.after {
                    total_write_bytes += after.len() as u64 / 2;
                }
                if let Some(before) = &entry.before {
                    total_read_bytes += before.len() as u64 / 2;
                }
            }
            DiffChangeType::Deleted | DiffChangeType::Unchanged => {
                if let Some(before) = &entry.before {
                    total_read_bytes += before.len() as u64 / 2;
                }
            }
        }
    }

    // --- Budget aggregation ------------------------------------------------
    // We walk the raw trace events once and accumulate per-slot accumulators
    // keyed by the slot name. CPU and memory snapshots are stored with each
    // event, so we compute the *delta* between consecutive events within the
    // same context (host function call → return; invocation start → end).

    let host_fn_breakdown = build_host_fn_breakdown(&result.events);
    let method_breakdown = build_method_breakdown(&result.events);

    let mut profile = ResourceProfile {
        total_cpu: result.total_cpu,
        cpu_limit: 0,
        total_memory: result.total_memory,
        memory_limit: 0,
        total_read_bytes,
        total_write_bytes,
        read_limit: 0,
        write_limit: 0,
        hotspots: Vec::new(),
        warnings: Vec::new(),
        host_fn_breakdown,
        method_breakdown,
    };

    if profile.cpu_limit > 0 {
        let cpu_usage = (profile.total_cpu as f64 / profile.cpu_limit as f64) * 100.0;
        if cpu_usage > 90.0 {
            profile.warnings.push(format!(
                "CPU usage is at {cpu_usage:.0}% of budget — consider increasing or optimizing"
            ));
        }
    }

    if profile.memory_limit > 0 {
        let mem_usage = (profile.total_memory as f64 / profile.memory_limit as f64) * 100.0;
        if mem_usage > 90.0 {
            profile.warnings.push(format!(
                "Memory usage is at {mem_usage:.0}% of budget — consider increasing or optimizing"
            ));
        }
    }

    if profile.write_limit > 0 {
        let write_usage = (profile.total_write_bytes as f64 / profile.write_limit as f64) * 100.0;
        if write_usage > 90.0 {
            profile.warnings.push(format!(
                "Write bytes usage is at {write_usage:.0}% of limit — consider reducing storage writes"
            ));
        }
    }

    Ok(profile)
}

// ---------------------------------------------------------------------------
// Host function breakdown
// ---------------------------------------------------------------------------
// For each `EnvCall` / `EnvRet` pair we compute the CPU delta and attribute
// it to the host function name.  When the matching return event carries a
// higher CPU counter than the call event, the difference is charged.  If only
// a call or only a return is recorded (truncated trace), the event is skipped.

fn build_host_fn_breakdown(
    events: &[crate::replay::sandbox::TraceEvent],
) -> Vec<BudgetEntry> {
    // Stack of (function_name, cpu_at_call, mem_at_call) for open calls.
    let mut open_calls: Vec<(String, u64, u64)> = Vec::new();
    // name → (count, cpu_total, mem_total)
    let mut acc: HashMap<String, (u64, u64, u64)> = HashMap::new();

    for event in events {
        match event.event_type {
            TraceEventType::HostFunctionCall => {
                let name = event
                    .data
                    .get("function")
                    .and_then(|v| v.as_str())
                    .unwrap_or("unknown")
                    .to_string();
                let cpu = event
                    .data
                    .get("cpu_insns")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0);
                let mem = event
                    .data
                    .get("mem_bytes")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0);
                open_calls.push((name, cpu, mem));
            }
            TraceEventType::HostFunctionReturn => {
                if let Some((name, cpu_start, mem_start)) = open_calls.pop() {
                    let cpu_end = event
                        .data
                        .get("cpu_insns")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(cpu_start);
                    let mem_end = event
                        .data
                        .get("mem_bytes")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(mem_start);
                    let cpu_delta = cpu_end.saturating_sub(cpu_start);
                    let mem_delta = mem_end.saturating_sub(mem_start);
                    let entry = acc.entry(name).or_insert((0, 0, 0));
                    entry.0 += 1;
                    entry.1 += cpu_delta;
                    entry.2 += mem_delta;
                }
            }
            _ => {}
        }
    }

    into_top_n(acc)
}

// ---------------------------------------------------------------------------
// Contract method breakdown
// ---------------------------------------------------------------------------
// `InvocationStart` / `InvocationEnd` events carry the contract function name
// (derived from the frame label).  We attribute the CPU delta between push
// and pop to that method name.

fn build_method_breakdown(
    events: &[crate::replay::sandbox::TraceEvent],
) -> Vec<BudgetEntry> {
    // Stack of (method_name, cpu_at_start, mem_at_start).
    let mut stack: Vec<(String, u64, u64)> = Vec::new();
    let mut acc: HashMap<String, (u64, u64, u64)> = HashMap::new();

    for event in events {
        match event.event_type {
            TraceEventType::InvocationStart => {
                let name = event
                    .data
                    .get("function")
                    .and_then(|v| v.as_str())
                    .unwrap_or("unknown")
                    .to_string();
                let cpu = event
                    .data
                    .get("cpu_insns")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0);
                let mem = event
                    .data
                    .get("mem_bytes")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0);
                stack.push((name, cpu, mem));
            }
            TraceEventType::InvocationEnd => {
                if let Some((name, cpu_start, mem_start)) = stack.pop() {
                    let cpu_end = event
                        .data
                        .get("cpu_insns")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(cpu_start);
                    let mem_end = event
                        .data
                        .get("mem_bytes")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(mem_start);
                    let cpu_delta = cpu_end.saturating_sub(cpu_start);
                    let mem_delta = mem_end.saturating_sub(mem_start);
                    let entry = acc.entry(name).or_insert((0, 0, 0));
                    entry.0 += 1;
                    entry.1 += cpu_delta;
                    entry.2 += mem_delta;
                }
            }
            _ => {}
        }
    }

    into_top_n(acc)
}

/// Convert the raw accumulator map into a stable top-N slice sorted by
/// descending CPU instructions. Entries with equal CPU are further sorted
/// alphabetically by name so the output order is deterministic.
fn into_top_n(acc: HashMap<String, (u64, u64, u64)>) -> Vec<BudgetEntry> {
    let mut entries: Vec<BudgetEntry> = acc
        .into_iter()
        .map(|(name, (count, cpu, mem))| BudgetEntry {
            name,
            invocation_count: count,
            cpu_instructions: cpu,
            memory_bytes: mem,
        })
        .collect();

    entries.sort_unstable_by(|a, b| {
        b.cpu_instructions
            .cmp(&a.cpu_instructions)
            .then_with(|| a.name.cmp(&b.name))
    });

    entries.truncate(TOP_N);
    entries
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::replay::sandbox::{TraceEvent, TraceEventType};
    use crate::types::trace::{BudgetEntry, LedgerEntryDiff, StateDiff};

    fn cpu_mem_event(event_type: TraceEventType, name: &str, cpu: u64, mem: u64) -> TraceEvent {
        TraceEvent {
            event_type,
            timestamp_us: 0,
            data: serde_json::json!({
                "function": name,
                "cpu_insns": cpu,
                "mem_bytes": mem,
            }),
        }
    }

    #[test]
    fn host_fn_breakdown_aggregates_deltas() {
        let events = vec![
            cpu_mem_event(TraceEventType::HostFunctionCall, "map_new", 0, 0),
            cpu_mem_event(TraceEventType::HostFunctionReturn, "map_new", 500, 100),
            cpu_mem_event(TraceEventType::HostFunctionCall, "map_new", 500, 100),
            cpu_mem_event(TraceEventType::HostFunctionReturn, "map_new", 900, 200),
            cpu_mem_event(TraceEventType::HostFunctionCall, "vec_push", 900, 200),
            cpu_mem_event(TraceEventType::HostFunctionReturn, "vec_push", 1200, 350),
        ];

        let breakdown = build_host_fn_breakdown(&events);

        let map_entry = breakdown.iter().find(|e| e.name == "map_new").unwrap();
        assert_eq!(map_entry.invocation_count, 2);
        assert_eq!(map_entry.cpu_instructions, 900); // 500 + 400
        assert_eq!(map_entry.memory_bytes, 200); // 100 + 100

        let vec_entry = breakdown.iter().find(|e| e.name == "vec_push").unwrap();
        assert_eq!(vec_entry.invocation_count, 1);
        assert_eq!(vec_entry.cpu_instructions, 300);
        assert_eq!(vec_entry.memory_bytes, 150);
    }

    #[test]
    fn method_breakdown_aggregates_invocations() {
        let events = vec![
            cpu_mem_event(TraceEventType::InvocationStart, "transfer", 0, 0),
            cpu_mem_event(TraceEventType::HostFunctionCall, "map_get", 0, 0),
            cpu_mem_event(TraceEventType::HostFunctionReturn, "map_get", 200, 50),
            cpu_mem_event(TraceEventType::InvocationEnd, "transfer", 400, 80),
            cpu_mem_event(TraceEventType::InvocationStart, "mint", 400, 80),
            cpu_mem_event(TraceEventType::InvocationEnd, "mint", 600, 120),
        ];

        let breakdown = build_method_breakdown(&events);

        let transfer = breakdown.iter().find(|e| e.name == "transfer").unwrap();
        assert_eq!(transfer.invocation_count, 1);
        assert_eq!(transfer.cpu_instructions, 400);
        assert_eq!(transfer.memory_bytes, 80);

        let mint = breakdown.iter().find(|e| e.name == "mint").unwrap();
        assert_eq!(mint.invocation_count, 1);
        assert_eq!(mint.cpu_instructions, 200);
        assert_eq!(mint.memory_bytes, 40);
    }

    #[test]
    fn breakdown_sorted_by_descending_cpu_then_name() {
        let events = vec![
            cpu_mem_event(TraceEventType::HostFunctionCall, "b_fn", 0, 0),
            cpu_mem_event(TraceEventType::HostFunctionReturn, "b_fn", 1000, 0),
            cpu_mem_event(TraceEventType::HostFunctionCall, "a_fn", 0, 0),
            cpu_mem_event(TraceEventType::HostFunctionReturn, "a_fn", 1000, 0),
            cpu_mem_event(TraceEventType::HostFunctionCall, "c_fn", 0, 0),
            cpu_mem_event(TraceEventType::HostFunctionReturn, "c_fn", 500, 0),
        ];

        // After accounting for cumulative counters:
        // b_fn: 1000, a_fn: 0 (started at 1000, ended at 1000), c_fn: starts at 1000-...
        // Let's use absolute deltas instead — reset per call.
        let events2 = vec![
            // b_fn 500 cpu
            cpu_mem_event(TraceEventType::HostFunctionCall, "b_fn", 100, 0),
            cpu_mem_event(TraceEventType::HostFunctionReturn, "b_fn", 600, 0),
            // a_fn 500 cpu (same, name should sort first)
            cpu_mem_event(TraceEventType::HostFunctionCall, "a_fn", 600, 0),
            cpu_mem_event(TraceEventType::HostFunctionReturn, "a_fn", 1100, 0),
            // c_fn 300 cpu
            cpu_mem_event(TraceEventType::HostFunctionCall, "c_fn", 1100, 0),
            cpu_mem_event(TraceEventType::HostFunctionReturn, "c_fn", 1400, 0),
        ];

        let breakdown = build_host_fn_breakdown(&events2);
        // a_fn and b_fn both 500; a_fn sorts before b_fn alphabetically
        assert_eq!(breakdown[0].name, "a_fn");
        assert_eq!(breakdown[1].name, "b_fn");
        assert_eq!(breakdown[2].name, "c_fn");
        assert_eq!(breakdown[0].cpu_instructions, 500);
        assert_eq!(breakdown[2].cpu_instructions, 300);
    }

    #[test]
    fn breakdown_capped_at_top_n() {
        // Build TOP_N + 5 distinct host functions each with 1 cpu.
        let mut events = Vec::new();
        let n = TOP_N + 5;
        for i in 0..n {
            let name = format!("fn_{i:02}");
            events.push(cpu_mem_event(TraceEventType::HostFunctionCall, &name, (i as u64) * 10, 0));
            events.push(cpu_mem_event(
                TraceEventType::HostFunctionReturn,
                &name,
                (i as u64) * 10 + 1,
                0,
            ));
        }
        let breakdown = build_host_fn_breakdown(&events);
        assert_eq!(breakdown.len(), TOP_N);
        // The top entry should have the highest CPU (the last-indexed fn had the highest counters).
        assert!(breakdown[0].cpu_instructions >= breakdown[TOP_N - 1].cpu_instructions);
    }

    #[test]
    fn generate_profile_includes_breakdowns() {
        let sandbox = crate::replay::sandbox::SandboxResult {
            trace_id: crate::types::trace::TraceId::new(),
            success: true,
            events: vec![
                cpu_mem_event(TraceEventType::InvocationStart, "transfer", 0, 0),
                cpu_mem_event(TraceEventType::HostFunctionCall, "map_new", 0, 0),
                cpu_mem_event(TraceEventType::HostFunctionReturn, "map_new", 200, 50),
                cpu_mem_event(TraceEventType::InvocationEnd, "transfer", 300, 60),
            ],
            final_state: Default::default(),
            total_cpu: 300,
            total_memory: 60,
            diagnostic_events: Vec::new(),
        };

        let diff = StateDiff {
            entries: vec![LedgerEntryDiff {
                key: "k1".to_string(),
                before: None,
                after: Some("aabb".to_string()),
                change_type: DiffChangeType::Created,
            }],
        };

        let profile = generate_profile(&sandbox, &diff).expect("profile ok");
        assert_eq!(profile.total_cpu, 300);
        assert!(!profile.method_breakdown.is_empty());
        assert_eq!(profile.method_breakdown[0].name, "transfer");
        assert!(!profile.host_fn_breakdown.is_empty());
        assert_eq!(profile.host_fn_breakdown[0].name, "map_new");
    }

    /// Verifies the breakdown logic against the fixture at
    /// `tests/fixtures/transactions/budget_breakdown.json`.
    ///
    /// The fixture encodes a known sequence of host-function call/return and
    /// invocation start/end events together with the expected aggregated values.
    /// This test reconstructs the same events in Rust and asserts the profiler
    /// produces matching output — giving a stable regression target whenever
    /// the aggregation logic changes.
    #[test]
    fn fixture_budget_breakdown_matches_expected() {
        // Load fixture (path is relative to the workspace root when tests run).
        let fixture_path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()   // crates/core  → crates
            .and_then(|p| p.parent()) // crates → workspace root
            .unwrap()
            .join("tests/fixtures/transactions/budget_breakdown.json");

        let fixture_text =
            std::fs::read_to_string(&fixture_path).expect("budget_breakdown fixture must exist");
        let fixture: serde_json::Value =
            serde_json::from_str(&fixture_text).expect("fixture must be valid JSON");

        // Reconstruct TraceEvent list from the fixture's `trace_events` array.
        let raw_events = fixture["trace_events"].as_array().expect("trace_events array");
        let events: Vec<TraceEvent> = raw_events
            .iter()
            .map(|ev| {
                let et = match ev["event_type"].as_str().unwrap() {
                    "InvocationStart" => TraceEventType::InvocationStart,
                    "InvocationEnd" => TraceEventType::InvocationEnd,
                    "HostFunctionCall" => TraceEventType::HostFunctionCall,
                    "HostFunctionReturn" => TraceEventType::HostFunctionReturn,
                    other => panic!("unknown event_type in fixture: {other}"),
                };
                TraceEvent {
                    event_type: et,
                    timestamp_us: 0,
                    data: serde_json::json!({
                        "function": ev["function"],
                        "cpu_insns": ev["cpu_insns"],
                        "mem_bytes": ev["mem_bytes"],
                    }),
                }
            })
            .collect();

        let hf_breakdown = build_host_fn_breakdown(&events);
        let method_breakdown = build_method_breakdown(&events);

        // Verify host-function breakdown against fixture expectations.
        let expected_hf = fixture["expected_host_fn_breakdown"]
            .as_array()
            .expect("expected_host_fn_breakdown array");
        for exp in expected_hf {
            let name = exp["name"].as_str().unwrap();
            let entry = hf_breakdown
                .iter()
                .find(|e| e.name == name)
                .unwrap_or_else(|| panic!("host fn '{name}' missing from breakdown"));
            assert_eq!(
                entry.invocation_count,
                exp["invocation_count"].as_u64().unwrap(),
                "invocation_count mismatch for '{name}'"
            );
            assert_eq!(
                entry.cpu_instructions,
                exp["cpu_instructions"].as_u64().unwrap(),
                "cpu_instructions mismatch for '{name}'"
            );
            assert_eq!(
                entry.memory_bytes,
                exp["memory_bytes"].as_u64().unwrap(),
                "memory_bytes mismatch for '{name}'"
            );
        }

        // Verify method breakdown against fixture expectations.
        let expected_methods = fixture["expected_method_breakdown"]
            .as_array()
            .expect("expected_method_breakdown array");
        for exp in expected_methods {
            let name = exp["name"].as_str().unwrap();
            let entry = method_breakdown
                .iter()
                .find(|e| e.name == name)
                .unwrap_or_else(|| panic!("method '{name}' missing from breakdown"));
            assert_eq!(
                entry.invocation_count,
                exp["invocation_count"].as_u64().unwrap(),
                "invocation_count mismatch for method '{name}'"
            );
            assert_eq!(
                entry.cpu_instructions,
                exp["cpu_instructions"].as_u64().unwrap(),
                "cpu_instructions mismatch for method '{name}'"
            );
            assert_eq!(
                entry.memory_bytes,
                exp["memory_bytes"].as_u64().unwrap(),
                "memory_bytes mismatch for method '{name}'"
            );
        }
    }
}
