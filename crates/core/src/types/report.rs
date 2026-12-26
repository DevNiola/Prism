use crate::decode::chain_analyzer::CallChain;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AuthEntryInfo {
    pub auth_type: String,
    pub address: String,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub contract_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
    Info,
    Warning,
    Error,
    Fatal,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RootCause {
    pub description: String,

    pub likelihood: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SuggestedFix {
    pub description: String,

    pub difficulty: String,

    pub requires_upgrade: bool,

    pub example: Option<String>,

    pub id: String,

    pub remedy_code: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ContractErrorInfo {
    pub contract_id: String,

    pub error_code: u32,

    pub error_name: Option<String>,

    pub doc_comment: Option<String>,

    pub learn_more: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransactionContext {
    pub tx_hash: String,

    pub ledger_sequence: u32,

    pub function_name: Option<String>,

    pub arguments: Vec<String>,

    pub return_value: Option<String>,

    pub fee: FeeBreakdown,

    pub resources: ResourceSummary,

    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub operation_index: Option<usize>,

    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub operation_count: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FeeBreakdown {
    pub total_charged_fee: i64,
    pub inclusion_fee: i64,
    pub resource_fee: i64,
    pub refundable_resource_fee: i64,
    pub refundable_fee: i64,
    pub non_refundable_fee: i64,
    pub bid_fee: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResourceSummary {
    pub cpu_instructions_used: u64,
    pub cpu_instructions_limit: u64,
    pub memory_bytes_used: u64,
    pub memory_bytes_limit: u64,
    pub read_bytes: u64,
    pub read_bytes_limit: u64,
    pub write_bytes: u64,
}

/// One edge in a cross-operation causal chain.
///
/// A link is emitted when a state change performed by operation `from_op`
/// (shared storage key, ledger entry modification, or auth-relevant write) is
/// touched by the later operation `to_op`, and that later operation fails.
/// `from_op`/`to_op` use the same zero-based operation index convention as
/// [`DiagnosticReport::operation_index`].
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CausalLink {
    pub from_op: usize,

    pub to_op: usize,

    pub storage_key: String,

    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FailureAttribution {
    pub contract_address: String,
    pub function_name: Option<String>,
    pub call_depth: usize,
    pub origin_description: String,
}

/// Structured diagnostics for a failed transaction.
///
/// ## Example
///
/// Classify a failed transaction response before building and serializing its report.
///
/// ```rust
/// use grat_core::decode::{host_error::classify_error, report::build_report};
/// use grat_core::DiagnosticReport;
/// use serde_json::json;
///
/// fn main() -> Result<(), Box<dyn std::error::Error>> {
///     let tx = json!({ "status": "FAILED", "errorCode": 50 });
///     let error = classify_error(&tx)?;
///     let report: DiagnosticReport = build_report(&error)?;
///
///     assert_eq!(report.error_code, 50);
///     println!("{}", serde_json::to_string_pretty(&report)?);
///     Ok(())
/// }
/// ```
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiagnosticReport {
    pub error_category: String,

    pub error_code: u32,

    pub error_name: String,

    pub summary: String,

    pub detailed_explanation: String,

    pub severity: Severity,

    pub root_causes: Vec<RootCause>,

    pub suggested_fixes: Vec<SuggestedFix>,

    pub contract_error: Option<ContractErrorInfo>,

    pub transaction_context: Option<TransactionContext>,

    pub related_errors: Vec<String>,

    pub cross_contract_attribution: Option<FailureAttribution>,

    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    pub auth_signatures: Vec<String>,

    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    pub auth_entries: Vec<AuthEntryInfo>,

    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub failing_contract_id: Option<String>,

    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub call_chain: Option<CallChain>,

    /// Full directed call graph for this transaction (populated when cross-contract
    /// calls are present in the diagnostic events).
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub call_graph: Option<crate::types::trace::CallGraph>,

    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub resource_diagnostics: Option<crate::decode::resource_analyzer::ResourceDiagnostics>,

    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub operation_index: Option<usize>,

    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub operation_count: Option<usize>,

    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub is_first_failure: Option<bool>,

    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub call_depth: Option<usize>,

    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    pub nested_reports: Vec<DiagnosticReport>,

    /// Soroban protocol version that was active when this report was produced.
    ///
    /// Populated from [`grat_core::SOROBAN_PROTOCOL_VERSION`] at decode time
    /// so that reports can be compared or reproduced across protocol upgrades.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub protocol_version: Option<u32>,

    pub learn_more: String,
}

impl DiagnosticReport {
    pub fn new(category: &str, code: u32, name: &str, summary: &str) -> Self {
        Self {
            error_category: category.to_string(),
            error_code: code,
            error_name: name.to_string(),
            summary: summary.to_string(),
            detailed_explanation: String::new(),
            severity: Severity::Error,
            root_causes: Vec::new(),
            suggested_fixes: Vec::new(),
            contract_error: None,
            transaction_context: None,
            related_errors: Vec::new(),
            cross_contract_attribution: None,
            auth_signatures: Vec::new(),
            auth_entries: Vec::new(),
            failing_contract_id: None,
            call_chain: None,
            call_graph: None,
            resource_diagnostics: None,
            operation_index: None,
            operation_count: None,
            is_first_failure: None,
            call_depth: None,
            nested_reports: Vec::new(),
            protocol_version: None,
            learn_more: "https://developers.stellar.org/docs/learn/smart-contracts/errors"
                .to_string(),
        }
    }
}
