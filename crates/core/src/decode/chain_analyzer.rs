//! # Chain Analyzer
//!
//! Reconstructs the full contract call chain from a chronological sequence of
//! [`DiagnosticEvent`] objects emitted during a Soroban transaction.
//!
//! ## Algorithm
//!
//! The analyzer maintains an explicit **stack** data structure that mirrors the
//! live call stack of the Soroban host at every point in the event sequence:
//!
//! - When an `fn_call` event is encountered the callee is **pushed** onto the
//!   stack, recording the contract address, function name, and current depth.
//! - When an `fn_return` event is encountered the top frame is **popped**.
//! - When a failure indicator is encountered (a topic matching `error`,
//!   `panic`, etc., an `ScVal::Error` payload, or
//!   `in_successful_contract_call = false`) the stack snapshot is captured and
//!   classified into **root cause** (deepest / first erroring frame) and
//!   **fault-line** (all frames that propagated the error upward).
//!
//! ## Recursive contract calls
//!
//! Recursive invocations are handled naturally: because we track depth as the
//! stack length at the moment the frame is pushed, a call from contract A to
//! contract A simply adds a new frame on top of an existing frame for A.
//! No special cycle detection is required and the algorithm terminates in
//! exactly O(n) time with respect to the number of events.
//!
//! ## Visual hierarchy
//!
//! The resulting [`CallChain`] exposes a `render_trace()` method that formats
//! the chain as an indented tree, for example:
//!
//! ```text
//! ? Router  (depth 0)
//!   ? LiquidityPool::swap  (depth 1)
//!     ? Token::transfer  [ROOT CAUSE]  (depth 2)
//!   ? LiquidityPool::swap  [FAULT LINE]  (depth 1)
//! ? Router  [FAULT LINE]  (depth 0)
//! ```

use serde::{Deserialize, Serialize};
use stellar_strkey::Contract as StrkeyContract;
use stellar_xdr::curr::{ContractEventBody, DiagnosticEvent, Hash, ScVal};

use crate::types::report::CausalLink;
use crate::xdr::diff::{OperationStateAccess, StorageModification};

// ---------------------------------------------------------------------------
// Public output types
// ---------------------------------------------------------------------------

/// Role a frame played when the transaction failed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FrameRole {
    /// This frame was executing normally and had not yet encountered an error.
    Normal,
    /// This frame is where the error was first raised (the deepest erroring
    /// frame in the chain at the point of first failure).
    RootCause,
    /// This frame itself did not raise the error but it propagated upward
    /// because a sub-invocation it triggered failed.
    FaultLine,
}

impl std::fmt::Display for FrameRole {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Normal => write!(f, "Normal"),
            Self::RootCause => write!(f, "Root Cause"),
            Self::FaultLine => write!(f, "Fault Line"),
        }
    }
}

/// A single frame captured from the call stack at the moment of failure.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChainFrame {
    /// Strkey-encoded contract address (`C...`).
    pub contract_address: String,

    /// The function name as reported in the `fn_call` event, if present.
    pub function_name: Option<String>,

    /// Call depth, where `0` is the top-level (outermost) invocation.
    pub depth: usize,

    /// Whether this frame was executing at the moment the first error was
    /// detected.
    pub is_error_frame: bool,

    /// The role this frame played in the failure.
    pub role: FrameRole,
}

impl ChainFrame {
    fn label(&self) -> String {
        match &self.function_name {
            Some(fn_name) => format!("{}::{}", self.contract_address, fn_name),
            None => self.contract_address.clone(),
        }
    }
}

/// Information about a detected failure pattern in diagnostic events.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FailurePatternMatch {
    pub pattern_name: String,
    pub description: String,
    pub explanation: String,
    pub confidence: String,
    pub detected_indicators: Vec<String>,
    pub suggested_fixes: Vec<String>,
}

/// The reconstructed call chain for a failed transaction.
///
/// Contains the ordered sequence of contract frames that were active when the
/// first failure was detected, plus a pre-formatted visual trace string.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CallChain {
    /// Ordered frames from outermost (depth 0) to innermost (highest depth).
    /// Only frames that were on the stack at the time of the first detected
    /// failure are included.
    pub frames: Vec<ChainFrame>,

    /// The index into `frames` of the frame identified as the root cause, or
    /// `None` when the chain is empty.
    pub root_cause_index: Option<usize>,

    /// Pre-formatted visual trace suitable for display in reports and CLI
    /// output.  Generated by [`CallChain::render_trace`].
    pub trace: String,

    /// A short human-readable summary of where the fault occurred.
    pub summary: String,

    /// Common failure patterns detected across the diagnostic events.
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    pub pattern_matches: Vec<FailurePatternMatch>,
}

impl CallChain {
    /// Render a visual, indented representation of the call chain.
    ///
    /// Frames are ordered from outermost (shallowest depth) to innermost
    /// (deepest depth).  Root-cause frames are marked with `x ... [ROOT CAUSE]`
    /// and fault-line frames with `x ... [FAULT LINE]`.  Normal frames use `->`.
    pub fn render_trace(&self) -> String {
        if self.frames.is_empty() {
            return String::from("(no call chain captured)");
        }

        let mut lines: Vec<String> = Vec::with_capacity(self.frames.len());

        for frame in &self.frames {
            let indent = "  ".repeat(frame.depth);
            let label = frame.label();
            let depth_tag = format!("(depth {})", frame.depth);

            let line = match frame.role {
                FrameRole::RootCause => {
                    format!("{indent}x {label}  [ROOT CAUSE]  {depth_tag}")
                }
                FrameRole::FaultLine => {
                    format!("{indent}x {label}  [FAULT LINE]  {depth_tag}")
                }
                FrameRole::Normal => {
                    format!("{indent}-> {label}  {depth_tag}")
                }
            };

            lines.push(line);
        }

        lines.join("\n")
    }
}

// ---------------------------------------------------------------------------
// Internal frame used during stack construction
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub(crate) struct StackFrame {
    pub(crate) contract_address: String,
    pub(crate) function_name: Option<String>,
    pub(crate) depth: usize,
}

// ---------------------------------------------------------------------------
// ChainAnalyzer
// ---------------------------------------------------------------------------

/// Analyzes a sequence of [`DiagnosticEvent`] objects and reconstructs the
/// contract call chain at the point of first failure.
///
/// The analyzer is stateless; create a new instance with [`ChainAnalyzer::new`]
/// and call [`ChainAnalyzer::analyze`] as many times as needed.
pub struct ChainAnalyzer;

impl ChainAnalyzer {
    /// Create a new analyzer instance.
    pub fn new() -> Self {
        Self
    }

    /// Analyze `events` and return the reconstructed [`CallChain`], or `None`
    /// when the event sequence contains no failure indicators.
    ///
    /// The algorithm iterates the events exactly once (O(n)) and never
    /// re-visits events, so it is safe to call on arbitrarily long sequences
    /// without risk of infinite loops.
    pub fn analyze(&self, events: &[DiagnosticEvent]) -> Option<CallChain> {
        let mut stack: Vec<StackFrame> = Vec::new();

        for event in events {
            let ContractEventBody::V0(v0) = &event.event.body;

            let topics: Vec<String> = v0.topics.iter().filter_map(topic_to_string).collect();

            let first_topic = topics.first().map(String::as_str);

            // ----------------------------------------------------------------
            // Maintain the call stack
            // ----------------------------------------------------------------
            match first_topic {
                Some("fn_call") => {
                    let address = match &event.event.contract_id {
                        Some(hash) => hash_to_strkey(hash),
                        // Host-level fn_call events sometimes lack a contract_id;
                        // use the second topic (callee address hint) as a fallback.
                        None => topics
                            .get(1)
                            .cloned()
                            .unwrap_or_else(|| "<unknown>".to_string()),
                    };
                    // The function name is the second topic for fn_call events
                    // (first topic = "fn_call", second = function name).
                    let function_name = topics.get(1).cloned();
                    stack.push(StackFrame {
                        contract_address: address,
                        function_name,
                        depth: stack.len(),
                    });
                    continue;
                }
                Some("fn_return") => {
                    stack.pop();
                    continue;
                }
                _ => {}
            }

            // ----------------------------------------------------------------
            // Detect failure
            // ----------------------------------------------------------------
            if is_failure(event, &topics, &v0.data) {
                let mut chain = Self::build_chain(&stack, event);
                let patterns = Self::detect_patterns(events, &chain);
                if !patterns.is_empty() {
                    let names: Vec<&str> = patterns.iter().map(|p| p.pattern_name.as_str()).collect();
                    chain.summary.push_str(&format!("  |  Failure patterns: {}", names.join(", ")));
                    chain.pattern_matches = patterns;
                }
                return Some(chain);
            }
        }

        None
    }

    /// Detect common failure patterns from diagnostic events and the call chain.
    pub fn detect_patterns(events: &[DiagnosticEvent], chain: &CallChain) -> Vec<FailurePatternMatch> {
        let mut matches = Vec::new();
        let mut all_topics = Vec::new();
        let mut all_text = String::new();

        for ev in events {
            if let ContractEventBody::V0(v0) = &ev.event.body {
                for t in &v0.topics {
                    if let Some(s) = topic_to_string(t) {
                        all_topics.push(s.to_lowercase());
                    }
                }
                all_text.push_str(&format!(" {:?} ", v0.data).to_lowercase());
            }
        }
        let topics_str = all_topics.join(" ");
        let full_text = format!("{} {}", topics_str, all_text);

        // Pattern 1: Insufficient balance + auth failure
        let has_balance = full_text.contains("balance") || full_text.contains("underfunded") || full_text.contains("insufficient");
        let has_auth = full_text.contains("auth") || full_text.contains("signature") || full_text.contains("unauthorized");
        if has_balance && has_auth {
            matches.push(FailurePatternMatch {
                pattern_name: "InsufficientBalanceWithAuthFailure".to_string(),
                description: "Insufficient balance combined with authorization failure".to_string(),
                explanation: "The transaction failed during authorization while operating on an account with insufficient balance or uninitialized reserves.".to_string(),
                confidence: "High".to_string(),
                detected_indicators: vec![
                    "Detected authorization failure event".to_string(),
                    "Detected insufficient balance error indicator".to_string(),
                ],
                suggested_fixes: vec![
                    "Verify the source account has sufficient available XLM and token reserves prior to signing.".to_string(),
                    "Ensure contract authorizations and account trustlines are in place before transaction submission.".to_string(),
                ],
            });
        }

        // Pattern 2: Budget exceeded + large storage read
        let has_budget = full_text.contains("budget") || full_text.contains("cpu_limit") || full_text.contains("insns") || full_text.contains("mem_bytes");
        let has_storage = full_text.contains("storage") || full_text.contains("read") || full_text.contains("ledger_entry");
        if has_budget && has_storage {
            matches.push(FailurePatternMatch {
                pattern_name: "BudgetExceededWithLargeStorageRead".to_string(),
                description: "Budget limit exceeded during heavy storage read operations".to_string(),
                explanation: "The Soroban budget was exhausted while loading or querying contract storage entries.".to_string(),
                confidence: "High".to_string(),
                detected_indicators: vec![
                    "Detected budget limit exhaustion indicator".to_string(),
                    "Detected storage read / footprint access".to_string(),
                ],
                suggested_fixes: vec![
                    "Increase the transaction CPU instruction limit in SorobanResources.".to_string(),
                    "Break large contract storage queries into paginated batches to reduce single-invocation resource consumption.".to_string(),
                ],
            });
        }

        // Pattern 3: Expired ledger entry / TTL
        let has_expired = full_text.contains("expired") || full_text.contains("ttl") || full_text.contains("liveto");
        if has_expired {
            matches.push(FailurePatternMatch {
                pattern_name: "ExpiredStorageEntryAccess".to_string(),
                description: "Attempted access to an expired contract storage entry".to_string(),
                explanation: "The contract attempted to read or modify a storage entry whose Time-To-Live (TTL) has passed.".to_string(),
                confidence: "High".to_string(),
                detected_indicators: vec![
                    "Detected storage TTL expiration event".to_string(),
                ],
                suggested_fixes: vec![
                    "Submit an ExtendFootprintTTL operation to restore and prolong the entry lifetime.".to_string(),
                    "Ensure rent bump operations are triggered before entry expiration.".to_string(),
                ],
            });
        }

        // Pattern 4: Deep recursion / call depth
        if chain.frames.len() >= 4 {
            matches.push(FailurePatternMatch {
                pattern_name: "DeepRecursionOrCascadeFailure".to_string(),
                description: "Call stack exceeded safe recursion threshold before failing".to_string(),
                explanation: format!("The transaction reached a call stack depth of {} contracts, indicating an unconstrained recursion loop or cascade.", chain.frames.len()),
                confidence: "Medium".to_string(),
                detected_indicators: vec![
                    format!("Call depth reached {} frames", chain.frames.len()),
                ],
                suggested_fixes: vec![
                    "Inspect the contract invocation graph to remove cyclic or recursive cross-contract calls.".to_string(),
                    "Implement a reentrancy guard or maximum call depth check in contract logic.".to_string(),
                ],
            });
        }

        matches
    }

    // -----------------------------------------------------------------------
    // Private helpers
    // -----------------------------------------------------------------------

    /// Assemble a [`CallChain`] from the current stack snapshot and the event
    /// that triggered the failure detection.
    fn build_chain(stack: &[StackFrame], failing_event: &DiagnosticEvent) -> CallChain {
        if stack.is_empty() {
            // Failure occurred before any fn_call was seen - synthesize a
            // single-frame chain from the event's own contract_id.
            let address = failing_event
                .event
                .contract_id
                .as_ref()
                .map_or_else(|| "<unknown>".to_string(), hash_to_strkey);

            let frame = ChainFrame {
                contract_address: address.clone(),
                function_name: None,
                depth: 0,
                is_error_frame: true,
                role: FrameRole::RootCause,
            };
            let summary = format!("Root cause: {address} (no call chain captured)");
            let chain = CallChain {
                frames: vec![frame],
                root_cause_index: Some(0),
                trace: String::new(), // filled below
                summary,
                pattern_matches: Vec::new(),
            };
            return Self::finalize(chain);
        }

        // The deepest frame (innermost) is the root cause; everything above it
        // in the stack is a fault-line frame.
        let root_cause_index = stack.len().saturating_sub(1);

        let frames: Vec<ChainFrame> = stack
            .iter()
            .enumerate()
            .map(|(i, sf)| {
                let role = if i == root_cause_index {
                    FrameRole::RootCause
                } else {
                    FrameRole::FaultLine
                };
                ChainFrame {
                    contract_address: sf.contract_address.clone(),
                    function_name: sf.function_name.clone(),
                    depth: sf.depth,
                    is_error_frame: i == root_cause_index,
                    role,
                }
            })
            .collect();

        let root_frame = &frames[root_cause_index];
        let summary = format!(
            "Root cause: {}  |  Fault line: {} contract(s) affected",
            root_frame.label(),
            frames.len().saturating_sub(1),
        );

        let chain = CallChain {
            frames,
            root_cause_index: Some(root_cause_index),
            trace: String::new(), // filled by finalize
            summary,
            pattern_matches: Vec::new(),
        };
        Self::finalize(chain)
    }

    /// Populate the `trace` field by calling `render_trace` on the chain.
    fn finalize(mut chain: CallChain) -> CallChain {
        chain.trace = chain.render_trace();
        chain
    }
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------
//
// These were originally private methods on `ChainAnalyzer`. They are now
// crate-visible free functions so that `deepest_error::DeepestErrorFinder`
// (which needs the exact same call-stack tracking and failure-detection
// logic to walk the full event cascade) can reuse them without duplicating
// the logic.

/// Extract a string representation of an `ScVal` topic.
pub(crate) fn topic_to_string(val: &ScVal) -> Option<String> {
    match val {
        ScVal::Symbol(sym) => Some(sym.to_string()),
        ScVal::String(s) => Some(s.to_string()),
        _ => None,
    }
}

/// Returns `true` when an event is considered a failure indicator.
pub(crate) fn is_failure(event: &DiagnosticEvent, topics: &[String], data: &ScVal) -> bool {
    // The host sets this flag to false for every event inside a failing frame.
    if !event.in_successful_contract_call {
        return true;
    }

    // An ScVal::Error payload always signals a contract-level error.
    if matches!(data, ScVal::Error(_)) {
        return true;
    }

    // Well-known failure topic keywords.
    topics.iter().any(|t| {
        let lower = t.to_ascii_lowercase();
        lower == "error"
            || lower == "panic"
            || lower == "revert"
            || lower == "hosterror"
            || lower.contains("failed")
            || lower.contains("trap")
    })
}

/// Encode a 32-byte hash as a Stellar contract strkey (`C...`).
pub(crate) fn hash_to_strkey(hash: &Hash) -> String {
    StrkeyContract(hash.0).to_string()
}

impl Default for ChainAnalyzer {
    fn default() -> Self {
        Self::new()
    }
}

// ---------------------------------------------------------------------------
// Convenience free function
// ---------------------------------------------------------------------------

/// Analyze `events` with a default [`ChainAnalyzer`] and return the
/// reconstructed [`CallChain`], or `None` if no failure was detected.
pub fn analyze_call_chain(events: &[DiagnosticEvent]) -> Option<CallChain> {
    ChainAnalyzer::new().analyze(events)
}

// ---------------------------------------------------------------------------
// Cross-operation causal chains
// ---------------------------------------------------------------------------

/// Outcome of a single decoded operation of a multi-operation transaction.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OperationOutcome {
    /// Zero-based envelope operation index this outcome belongs to.
    pub index: usize,

    /// Whether the operation failed (it was attempted and did not succeed).
    pub failed: bool,

    /// The operation's XDR result code (e.g. `Trapped`, `Success`).
    pub error_code: String,
}

/// State context for a single operation, consumed by
/// [`CrossOperationAnalyzer`] to reconstruct cross-operation dependencies.
#[derive(Debug, Clone)]
pub struct OperationStateContext {
    /// Zero-based envelope operation index this context belongs to.
    pub index: usize,

    /// Read/write footprint derived from the operation's ledger-entry changes.
    pub access: OperationStateAccess,

    /// Contracts that must authorize this operation (auth entries).
    pub auth_contracts: Vec<String>,
}

impl Default for OperationStateContext {
    fn default() -> Self {
        Self {
            index: 0,
            access: OperationStateAccess::default(),
            auth_contracts: Vec::new(),
        }
    }
}

/// Reconstructs causal chains that span the operations of a single
/// multi-operation transaction.
///
/// [`ChainAnalyzer`] links frames *within* one operation's call stack; this
/// analyzer links *operations* to each other. An operation that fails after
/// touching a storage key (or ledger entry) that an earlier operation wrote is
/// linked to that earlier operation, because the earlier write is part of the
/// causal history of the later failure. Failures with no shared state stay
/// independent, and single-operation transactions can never produce a link.
pub struct CrossOperationAnalyzer;

impl CrossOperationAnalyzer {
    /// Create a new analyzer instance.
    pub fn new() -> Self {
        Self
    }

    /// Return every causal link between the operations described by
    /// `outcomes` and `contexts`.
    ///
    /// Both slices are indexed by operation; entries may be sparse (their
    /// `index` field is authoritative). Links are emitted ordered by the
    /// failing operation, so a chain `op0 -> op1 -> op2` yields its edges in
    /// causal order.
    pub fn analyze(
        &self,
        outcomes: &[OperationOutcome],
        contexts: &[OperationStateContext],
    ) -> Vec<CausalLink> {
        let mut links = Vec::new();

        for outcome in outcomes.iter().filter(|outcome| outcome.failed) {
            let Some(target) = context_for(contexts, outcome.index) else {
                continue;
            };

            if let Some((from_op, storage_key)) =
                self.storage_dependency(contexts, target.index, &target.access)
            {
                links.push(self.storage_link(contexts, outcome, from_op, storage_key));
                continue;
            }

            if let Some((from_op, storage_key)) = self.auth_dependency(contexts, target) {
                links.push(self.auth_link(contexts.len(), outcome, from_op, storage_key));
            }
        }

        links
    }

    // -------------------------------------------------------------------
    // Private helpers
    // -------------------------------------------------------------------

    /// Earliest earlier operation whose written key the failing operation
    /// also read or wrote.
    fn storage_dependency(
        &self,
        contexts: &[OperationStateContext],
        failing_index: usize,
        target: &OperationStateAccess,
    ) -> Option<(usize, String)> {
        for source in contexts
            .iter()
            .filter(|context| context.index < failing_index)
        {
            for key in &source.access.writes {
                if target.reads.contains(key) || target.writes.contains(key) {
                    return Some((source.index, key.clone()));
                }
            }
        }
        None
    }

    /// Earliest earlier operation that wrote storage owned by a contract which
    /// must authorize the failing operation.
    fn auth_dependency(
        &self,
        contexts: &[OperationStateContext],
        target: &OperationStateContext,
    ) -> Option<(usize, String)> {
        for source in contexts
            .iter()
            .filter(|context| context.index < target.index)
        {
            for contract in &target.auth_contracts {
                let prefix = format!("contract_data/{contract}/");
                if let Some(key) = source
                    .access
                    .writes
                    .iter()
                    .find(|key| key.starts_with(&prefix))
                {
                    return Some((source.index, key.clone()));
                }
            }
        }
        None
    }

    fn storage_link(
        &self,
        contexts: &[OperationStateContext],
        outcome: &OperationOutcome,
        from_op: usize,
        storage_key: String,
    ) -> CausalLink {
        let modification = context_for(contexts, from_op)
            .and_then(|context| context.access.modifications.get(&storage_key))
            .cloned();
        let detail = modification
            .as_ref()
            .map(StorageModification::summary)
            .map(|summary| format!(" ({summary})"))
            .unwrap_or_default();
        let total = contexts.len();

        CausalLink {
            from_op,
            to_op: outcome.index,
            storage_key: storage_key.clone(),
            description: format!(
                "Operation {}/{} wrote {}{}; operation {}/{} failed with error code {} after \
                 touching the same storage key.",
                from_op + 1,
                total,
                storage_key,
                detail,
                outcome.index + 1,
                total,
                outcome.error_code,
            ),
        }
    }

    fn auth_link(
        &self,
        total: usize,
        outcome: &OperationOutcome,
        from_op: usize,
        storage_key: String,
    ) -> CausalLink {
        CausalLink {
            from_op,
            to_op: outcome.index,
            storage_key: storage_key.clone(),
            description: format!(
                "Operation {}/{} modified authorization-relevant state {}; operation {}/{} \
                 failed with error code {} when re-authorizing against it.",
                from_op + 1,
                total,
                storage_key,
                outcome.index + 1,
                total,
                outcome.error_code,
            ),
        }
    }
}

impl Default for CrossOperationAnalyzer {
    fn default() -> Self {
        Self::new()
    }
}

fn context_for(contexts: &[OperationStateContext], index: usize) -> Option<&OperationStateContext> {
    contexts.iter().find(|context| context.index == index)
}

/// Analyze cross-operation dependencies with a default
/// [`CrossOperationAnalyzer`]; see [`CrossOperationAnalyzer::analyze`].
pub fn analyze_cross_operation_chains(
    outcomes: &[OperationOutcome],
    contexts: &[OperationStateContext],
) -> Vec<CausalLink> {
    CrossOperationAnalyzer::new().analyze(outcomes, contexts)
}

// ---------------------------------------------------------------------------

// Unit tests
// ---------------------------------------------------------------------------
//
// `DeepestErrorFinder` and its tests now live in their own module —
// see `crate::decode::deepest_error`.

#[cfg(test)]
mod tests {
    use super::*;
    use stellar_xdr::curr::{
        ContractEvent, ContractEventBody, ContractEventType, ContractEventV0, ExtensionPoint, Hash,
        ScSymbol, ScVal,
    };

    // -----------------------------------------------------------------------
    // Test helpers
    // -----------------------------------------------------------------------

    fn contract_hash(seed: u8) -> Hash {
        Hash([seed; 32])
    }

    fn strkey(seed: u8) -> String {
        StrkeyContract(contract_hash(seed).0).to_string()
    }

    fn make_event(
        contract_id: Option<Hash>,
        topics: Vec<ScVal>,
        data: ScVal,
        in_successful_contract_call: bool,
    ) -> DiagnosticEvent {
        DiagnosticEvent {
            in_successful_contract_call,
            event: ContractEvent {
                ext: ExtensionPoint::V0,
                contract_id,
                type_: ContractEventType::Diagnostic,
                body: ContractEventBody::V0(ContractEventV0 {
                    topics: topics.try_into().expect("topics VecM"),
                    data,
                }),
            },
        }
    }

    fn sym(s: &str) -> ScVal {
        ScVal::Symbol(ScSymbol(s.try_into().expect("symbol string")))
    }

    fn fn_call(contract: Hash, function: &str) -> DiagnosticEvent {
        make_event(
            Some(contract),
            vec![sym("fn_call"), sym(function)],
            ScVal::Void,
            true,
        )
    }

    fn fn_return(contract: Hash) -> DiagnosticEvent {
        make_event(Some(contract), vec![sym("fn_return")], ScVal::Void, true)
    }

    fn error_event(contract: Hash, msg: &str) -> DiagnosticEvent {
        make_event(
            Some(contract),
            vec![sym("error"), sym(msg)],
            ScVal::Void,
            false,
        )
    }

    // -----------------------------------------------------------------------
    // No events -> no chain
    // -----------------------------------------------------------------------

    #[test]
    fn empty_events_returns_none() {
        assert!(ChainAnalyzer::new().analyze(&[]).is_none());
    }

    // -----------------------------------------------------------------------
    // No failure events -> no chain
    // -----------------------------------------------------------------------

    #[test]
    fn no_failure_returns_none() {
        let events = vec![
            fn_call(contract_hash(1), "swap"),
            fn_return(contract_hash(1)),
        ];
        assert!(ChainAnalyzer::new().analyze(&events).is_none());
    }

    // -----------------------------------------------------------------------
    // Single contract fails -> root cause, no fault line
    // -----------------------------------------------------------------------

    #[test]
    fn single_contract_failure_is_root_cause() {
        let h1 = contract_hash(1);
        let events = vec![
            fn_call(h1.clone(), "transfer"),
            error_event(h1.clone(), "insufficient balance"),
        ];

        let chain = ChainAnalyzer::new()
            .analyze(&events)
            .expect("chain should be found");

        assert_eq!(chain.frames.len(), 1);
        assert_eq!(chain.root_cause_index, Some(0));
        assert_eq!(chain.frames[0].role, FrameRole::RootCause);
        assert_eq!(chain.frames[0].contract_address, strkey(1));
        assert_eq!(chain.frames[0].function_name.as_deref(), Some("transfer"));
    }

    // -----------------------------------------------------------------------
    // A -> B -> C, C fails: C = root cause, A and B = fault line
    // -----------------------------------------------------------------------

    #[test]
    fn nested_three_level_failure_identifies_root_cause_and_fault_line() {
        let (h1, h2, h3) = (contract_hash(1), contract_hash(2), contract_hash(3));

        let events = vec![
            fn_call(h1.clone(), "route"),
            fn_call(h2.clone(), "swap"),
            fn_call(h3.clone(), "transfer"),
            error_event(h3.clone(), "trapped"),
        ];

        let chain = ChainAnalyzer::new()
            .analyze(&events)
            .expect("chain should be found");

        assert_eq!(chain.frames.len(), 3);

        assert_eq!(chain.frames[0].contract_address, strkey(1));
        assert_eq!(chain.frames[0].role, FrameRole::FaultLine);
        assert_eq!(chain.frames[0].depth, 0);

        assert_eq!(chain.frames[1].contract_address, strkey(2));
        assert_eq!(chain.frames[1].role, FrameRole::FaultLine);
        assert_eq!(chain.frames[1].depth, 1);

        assert_eq!(chain.frames[2].contract_address, strkey(3));
        assert_eq!(chain.frames[2].role, FrameRole::RootCause);
        assert_eq!(chain.frames[2].depth, 2);
        assert_eq!(chain.root_cause_index, Some(2));
    }

    // -----------------------------------------------------------------------
    // Recursive call: A -> B -> A -> fails (no infinite loop)
    // -----------------------------------------------------------------------

    #[test]
    fn recursive_call_does_not_loop_and_identifies_correct_frame() {
        let (h1, h2) = (contract_hash(10), contract_hash(20));

        let events = vec![
            fn_call(h1.clone(), "entry"),
            fn_call(h2.clone(), "helper"),
            fn_call(h1.clone(), "callback"),
            error_event(h1.clone(), "panic"),
        ];

        let chain = ChainAnalyzer::new()
            .analyze(&events)
            .expect("chain should be found");

        assert_eq!(chain.frames.len(), 3);
        assert_eq!(chain.frames[2].depth, 2);
        assert_eq!(chain.frames[2].role, FrameRole::RootCause);
        assert_eq!(chain.frames[2].contract_address, strkey(10));
        assert_eq!(chain.frames[0].role, FrameRole::FaultLine);
    }

    // -----------------------------------------------------------------------
    // fn_return before failure correctly unwinds the stack
    // -----------------------------------------------------------------------

    #[test]
    fn completed_frame_is_not_on_stack_when_later_failure_occurs() {
        let (h1, h2, h3) = (contract_hash(1), contract_hash(2), contract_hash(3));

        let events = vec![
            fn_call(h1.clone(), "outer"),
            fn_call(h2.clone(), "inner"),
            fn_return(h2.clone()),
            fn_call(h3.clone(), "another"),
            error_event(h3.clone(), "failed"),
        ];

        let chain = ChainAnalyzer::new()
            .analyze(&events)
            .expect("chain should be found");

        assert_eq!(chain.frames.len(), 2);
        assert_eq!(chain.frames[0].contract_address, strkey(1));
        assert_eq!(chain.frames[1].contract_address, strkey(3));
        assert_eq!(chain.frames[1].role, FrameRole::RootCause);
    }

    // -----------------------------------------------------------------------
    // Failure before any fn_call: synthesized single-frame chain
    // -----------------------------------------------------------------------

    #[test]
    fn failure_before_any_fn_call_produces_single_synthesized_frame() {
        let h1 = contract_hash(5);
        let events = vec![error_event(h1.clone(), "early panic")];

        let chain = ChainAnalyzer::new()
            .analyze(&events)
            .expect("chain should be found");

        assert_eq!(chain.frames.len(), 1);
        assert_eq!(chain.frames[0].depth, 0);
        assert_eq!(chain.frames[0].role, FrameRole::RootCause);
    }

    // -----------------------------------------------------------------------
    // ScVal::Error payload triggers failure detection
    // -----------------------------------------------------------------------

    #[test]
    fn scval_error_payload_triggers_failure() {
        let h1 = contract_hash(7);
        let events = vec![
            fn_call(h1.clone(), "call"),
            make_event(
                Some(h1.clone()),
                vec![sym("status")],
                ScVal::Error(stellar_xdr::curr::ScError::Contract(42)),
                true,
            ),
        ];

        let chain = ChainAnalyzer::new()
            .analyze(&events)
            .expect("chain with ScVal::Error payload");

        assert_eq!(chain.frames[0].role, FrameRole::RootCause);
    }

    // -----------------------------------------------------------------------
    // in_successful_contract_call = false triggers failure
    // -----------------------------------------------------------------------

    #[test]
    fn unsuccessful_call_flag_triggers_failure() {
        let h1 = contract_hash(8);
        let events = vec![
            fn_call(h1.clone(), "execute"),
            make_event(Some(h1.clone()), vec![sym("transfer")], ScVal::Void, false),
        ];

        let chain = ChainAnalyzer::new()
            .analyze(&events)
            .expect("chain with unsuccessful flag");

        assert_eq!(chain.frames.len(), 1);
        assert_eq!(chain.frames[0].role, FrameRole::RootCause);
    }

    // -----------------------------------------------------------------------
    // Trace rendering - no panic, contains expected markers
    // -----------------------------------------------------------------------

    #[test]
    fn render_trace_contains_root_cause_and_fault_line_markers() {
        let (h1, h2) = (contract_hash(1), contract_hash(2));
        let events = vec![
            fn_call(h1.clone(), "outer"),
            fn_call(h2.clone(), "inner"),
            error_event(h2.clone(), "boom"),
        ];

        let chain = ChainAnalyzer::new().analyze(&events).expect("chain");

        let trace = chain.render_trace();
        assert!(
            trace.contains("[ROOT CAUSE]"),
            "trace must mark the root cause: {trace}"
        );
        assert!(
            trace.contains("[FAULT LINE]"),
            "trace must mark the fault line: {trace}"
        );
    }

    // -----------------------------------------------------------------------
    // Convenience free function delegates to ChainAnalyzer
    // -----------------------------------------------------------------------

    #[test]
    fn analyze_call_chain_free_fn_returns_same_result_as_struct() {
        let h1 = contract_hash(9);
        let events = vec![fn_call(h1.clone(), "go"), error_event(h1.clone(), "nope")];

        let via_fn = analyze_call_chain(&events);
        let via_struct = ChainAnalyzer::new().analyze(&events);

        assert_eq!(via_fn.is_some(), via_struct.is_some());
        let fn_chain = via_fn.unwrap();
        let struct_chain = via_struct.unwrap();
        assert_eq!(fn_chain.frames.len(), struct_chain.frames.len());
        assert_eq!(fn_chain.root_cause_index, struct_chain.root_cause_index);
    }

    // -----------------------------------------------------------------------
    // Default impl
    // -----------------------------------------------------------------------

    #[test]
    fn default_impl_behaves_like_new() {
        let h1 = contract_hash(11);
        let events = vec![fn_call(h1.clone(), "init"), error_event(h1.clone(), "err")];
        let a = ChainAnalyzer::new().analyze(&events);
        let b = ChainAnalyzer::new().analyze(&events);
        assert_eq!(a.is_some(), b.is_some());
    }

    #[test]
    fn test_detects_insufficient_balance_with_auth_failure_pattern() {
        let h = contract_hash(12);
        let events = vec![
            fn_call(h.clone(), "transfer"),
            error_event(h.clone(), "auth_failed: insufficient_balance for account"),
        ];

        let chain = ChainAnalyzer::new().analyze(&events).expect("Should produce chain");
        assert!(!chain.pattern_matches.is_empty());
        let pattern = &chain.pattern_matches[0];
        assert_eq!(pattern.pattern_name, "InsufficientBalanceWithAuthFailure");
        assert!(!pattern.suggested_fixes.is_empty());
        assert!(chain.summary.contains("InsufficientBalanceWithAuthFailure"));
    }

    #[test]
    fn test_detects_budget_exceeded_with_large_storage_read_pattern() {
        let h = contract_hash(13);
        let events = vec![
            fn_call(h.clone(), "query_ledger"),
            error_event(h.clone(), "budget_exceeded: storage_read CPU insns limit reached"),
        ];

        let chain = ChainAnalyzer::new().analyze(&events).expect("Should produce chain");
        assert!(!chain.pattern_matches.is_empty());
        assert_eq!(chain.pattern_matches[0].pattern_name, "BudgetExceededWithLargeStorageRead");
    }
}
