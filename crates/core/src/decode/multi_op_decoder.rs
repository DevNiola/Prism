use crate::decode::chain_analyzer::{
    CrossOperationAnalyzer, OperationOutcome, OperationStateContext,
};
use crate::decode::function_call_decoder::FunctionCallDecoder;
use crate::error::{GratError, GratResult};
use crate::network::config::NetworkConfig;
use crate::rpc::SorobanRpcClient;
use crate::types::report::{CausalLink, DiagnosticReport, RootCause, Severity};
use crate::xdr::codec::XdrCodec;
use crate::xdr::diff::OperationStateAccess;
use serde::Serialize;
use serde_json::Value;
use stellar_xdr::curr::{
    ContractEvent, ContractEventBody, DiagnosticEvent, FeeBumpTransactionInnerTx, HostFunction,
    InnerTransactionResultResult, LedgerEntryChange, Operation, OperationBody, OperationResult,
    OperationResultTr, ScAddress, ScVal, SorobanTransactionMeta, TransactionEnvelope,
    TransactionMeta, TransactionResult, TransactionResultResult,
};

pub struct MultiOpDecoder {
    function_call_decoder: FunctionCallDecoder,
}

struct DecodedOperation {
    // One report-facing representation per envelope operation.
    operation_name: String,
    display_name: String,
    arguments: Vec<String>,
    return_value: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
struct DecodedOperationResult {
    success: bool,
    attempted: bool,
    category: String,
    code: String,
}

fn decode_contract_call(
    decoder: &FunctionCallDecoder,
    args: &stellar_xdr::curr::InvokeContractArgs,
    value: Option<&ScVal>,
) -> DecodedOperation {
    let call = decoder.decode(
        &args.function_name.to_string(),
        args.args.as_ref(),
        None,
        value,
        None,
    );
    DecodedOperation {
        operation_name: "InvokeHostFunction".into(),
        display_name: call.function_name,
        arguments: format_arguments(call.arguments),
        return_value: call.formatted_return_value,
    }
}

struct TransactionResultSet<'a> {
    // Results stay aligned with the envelope by index.
    operation_results: &'a [OperationResult],
    transaction_failure: Option<&'static str>,
    committed: bool,
}

fn format_arguments(values: Vec<crate::decode::DecodedArgument>) -> Vec<String> {
    values.into_iter().map(format_argument).collect()
}

fn format_argument(value: crate::decode::DecodedArgument) -> String {
    format!("{}: {}", value.name, value.formatted)
}

fn decode_operation_payload(
    decoder: &FunctionCallDecoder,
    operation: &Operation,
    return_value: Option<&ScVal>,
) -> DecodedOperation {
    let OperationBody::InvokeHostFunction(invoke) = &operation.body else {
        return DecodedOperation {
            operation_name: operation.body.name().to_string(),
            display_name: operation.body.name().to_string(),
            arguments: extract_xdr_arguments(&operation.body),
            return_value: return_value.map(format_scval),
        };
    };
    match &invoke.host_function {
        HostFunction::InvokeContract(args) => decode_contract_call(decoder, args, return_value),
        function => DecodedOperation {
            operation_name: operation.body.name().to_string(),
            display_name: function.name().to_string(),
            arguments: extract_xdr_arguments(&operation.body),
            return_value: return_value.map(format_scval),
        },
    }
}

impl Default for MultiOpDecoder {
    fn default() -> Self {
        Self::new()
    }
}

impl MultiOpDecoder {
    #[must_use]
    pub fn new() -> Self {
        Self {
            function_call_decoder: FunctionCallDecoder::new(),
        }
    }

    /// Decode every operation in the envelope, preserving its original index.
    ///
    /// After every operation is decoded independently, a cross-operation
    /// dependency analysis runs over the whole set: operations that failed
    /// after touching storage (or ledger entries, or authorization state)
    /// written by an earlier operation are linked into a shared
    /// `causal_chain`, and the failing report's root cause is rewritten to
    /// point at the earliest operation in that chain.
    pub fn decode_transaction(&self, tx_data: &Value) -> GratResult<Vec<DiagnosticReport>> {
        let envelope = decode_required_xdr::<TransactionEnvelope>(tx_data, "envelopeXdr")?;
        let tx_result = decode_required_xdr::<TransactionResult>(tx_data, "resultXdr")?;
        let operations = envelope_operations(&envelope);
        if operations.is_empty() {
            return Ok(Vec::new());
        }
        let results = transaction_result_set(&tx_result.result);
        let meta = decode_transaction_meta(tx_data)?;
        let soroban_meta = meta.as_ref().and_then(soroban_meta_of);
        let diagnostics = partition_diagnostic_events(
            soroban_meta
                .map(|m| m.diagnostic_events.as_ref())
                .unwrap_or_default(),
            operations,
        );
        let events = partition_contract_events(
            soroban_meta
                .map(|m| m.events.as_ref())
                .unwrap_or_default(),
            operations,
        );
        let single_return = single_invoke_contract_index(operations)
            .and_then(|index| soroban_meta.map(|m| (index, &m.return_value)));
        let resources =
            crate::decode::resource_analyzer::TransactionResultMeta::from_tx_data(tx_data);
        let summary = resource_summary(&resources);
        let fee = crate::decode::fee_analyzer::analyze_fee_breakdown(tx_data);

        let mut decoded_operations = Vec::with_capacity(operations.len());
        for (index, operation) in operations.iter().enumerate() {
            let diagnostics = diagnostics
                .get(index)
                .map(Vec::as_slice)
                .unwrap_or_default();
            let return_value = return_value_from_events(diagnostics).or_else(|| {
                single_return
                    .and_then(|(return_index, value)| (return_index == index).then_some(value))
            });
            decoded_operations.push((
                self.decode_operation(operation, return_value),
                decode_operation_result(
                    operation,
                    results.operation_results.get(index),
                    results.transaction_failure,
                ),
            ));
        }

        let change_sets = operation_change_sets(meta.as_ref(), operations.len());
        let contexts: Vec<OperationStateContext> = operations
            .iter()
            .enumerate()
            .map(|(index, operation)| OperationStateContext {
                index,
                access: OperationStateAccess::from_changes(
                    change_sets
                        .get(index)
                        .map(Vec::as_slice)
                        .unwrap_or_default(),
                ),
                auth_contracts: auth_contract_addresses(operation),
            })
            .collect();
        let outcomes: Vec<OperationOutcome> = decoded_operations
            .iter()
            .enumerate()
            .map(|(index, (_, result))| OperationOutcome {
                index,
                failed: !result.success && result.attempted,
                error_code: result.code.clone(),
            })
            .collect();
        let causal_chain = CrossOperationAnalyzer::new().analyze(&outcomes, &contexts);

        let mut reports = Vec::with_capacity(operations.len());
        for ((index, operation), (decoded, result)) in operations
            .iter()
            .enumerate()
            .zip(decoded_operations.into_iter())
        {
            let diagnostics = diagnostics
                .get(index)
                .map(Vec::as_slice)
                .unwrap_or_default();
            reports.push(build_operation_report(
                tx_data,
                operations.len(),
                index,
                operation,
                decoded,
                result,
                results.committed,
                diagnostics,
                events.get(index).map(Vec::as_slice).unwrap_or_default(),
                &resources,
                fee.clone(),
                summary.clone(),
            ));
        }

        attach_causal_chains(&mut reports, &causal_chain);

        Ok(reports)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use stellar_xdr::curr::{
        ContractDataDurability, ContractDataEntry, ExtensionPoint, Hash, InflationResult,
        InvokeContractArgs, InvokeHostFunctionOp, InvokeHostFunctionResult, LedgerEntry,
        LedgerEntryChange, LedgerEntryData, LedgerEntryExt, Memo, MuxedAccount, Preconditions,
        ScSymbol, SequenceNumber, SorobanTransactionMeta, SorobanTransactionMetaExt, Transaction,
        TransactionExt, TransactionMetaV3, TransactionResultExt, TransactionV1Envelope, Uint32,
        Uint256, VecM,
    };

    fn operation(body: OperationBody) -> Operation {
        Operation {
            source_account: None,
            body,
        }
    }

    #[test]
    fn classic_success_is_not_reported_as_non_invoke_failure() {
        let operation = operation(OperationBody::Inflation);
        let result = OperationResult::OpInner(OperationResultTr::Inflation(
            InflationResult::Success(VecM::default()),
        ));
        let decoded = decode_operation_result(&operation, Some(&result), None);
        assert!(decoded.success);
        assert!(decoded.attempted);
        assert_eq!(decoded.category, "ClassicStellar");
        assert_eq!(decoded.code, "Success");
    }

    #[test]
    fn missing_result_is_not_fabricated_as_success() {
        let operation = operation(OperationBody::Inflation);
        let decoded = decode_operation_result(&operation, None, Some("TxBadSeq"));
        assert!(!decoded.success);
        assert!(!decoded.attempted);
        assert_eq!(decoded.code, "TxBadSeq");
    }

    #[test]
    fn result_type_must_match_envelope_operation() {
        let operation = operation(OperationBody::Inflation);
        let result = OperationResult::OpInner(OperationResultTr::InvokeHostFunction(
            stellar_xdr::curr::InvokeHostFunctionResult::Trapped,
        ));
        let decoded = decode_operation_result(&operation, Some(&result), Some("TxFailed"));
        assert!(!decoded.success);
        assert_eq!(decoded.category, "Xdr");
        assert_eq!(decoded.code, "OperationResultTypeMismatch");
    }

    // -------------------------------------------------------------------
    // Cross-operation causal chain fixtures
    // -------------------------------------------------------------------

    fn symbol(value: &str) -> ScVal {
        ScVal::Symbol(ScSymbol(value.try_into().expect("symbol string")))
    }

    fn invoke_contract_operation(contract_seed: u8, function: &str) -> Operation {
        Operation {
            source_account: None,
            body: OperationBody::InvokeHostFunction(InvokeHostFunctionOp {
                host_function: HostFunction::InvokeContract(InvokeContractArgs {
                    contract_address: ScAddress::Contract(Hash([contract_seed; 32])),
                    function_name: ScSymbol(function.try_into().expect("function symbol")),
                    args: VecM::default(),
                }),
                auth: VecM::default(),
            }),
        }
    }

    fn envelope_xdr(operations: Vec<Operation>) -> String {
        let tx = Transaction {
            source_account: MuxedAccount::Ed25519(Uint256([1; 32])),
            fee: 300,
            seq_num: SequenceNumber(42),
            cond: Preconditions::None,
            memo: Memo::None,
            operations: operations.try_into().expect("operations"),
            ext: TransactionExt::V0,
        };
        TransactionEnvelope::Tx(TransactionV1Envelope {
            tx,
            signatures: VecM::default(),
        })
        .to_xdr_base64()
        .expect("envelope xdr")
    }

    fn op_result(success: bool) -> OperationResult {
        OperationResult::OpInner(OperationResultTr::InvokeHostFunction(
            if success {
                InvokeHostFunctionResult::Success(Hash([0; 32]))
            } else {
                InvokeHostFunctionResult::Trapped
            },
        ))
    }

    fn failed_result_xdr(results: Vec<OperationResult>) -> String {
        TransactionResult {
            fee_charged: 150,
            result: TransactionResultResult::TxFailed(results.try_into().expect("results")),
            ext: TransactionResultExt::V0,
        }
        .to_xdr_base64()
        .expect("result xdr")
    }

    fn contract_data_entry(contract_seed: u8, key: &str, value: ScVal) -> ContractDataEntry {
        ContractDataEntry {
            ext: ExtensionPoint::V0,
            contract: ScAddress::Contract(Hash([contract_seed; 32])),
            key: symbol(key),
            durability: ContractDataDurability::Persistent,
            val: value,
        }
    }

    fn ledger_entry(entry: &ContractDataEntry) -> LedgerEntry {
        LedgerEntry {
            last_modified_ledger_seq: Uint32(1),
            data: LedgerEntryData::ContractData(entry.clone()),
            ext: LedgerEntryExt::V0,
        }
    }

    /// An `Updated` ledger-entry change for one contract-data key: a write.
    fn write_change(entry: &ContractDataEntry) -> LedgerEntryChange {
        LedgerEntryChange::Updated(ledger_entry(entry))
    }

    fn state_change(entry: &ContractDataEntry) -> LedgerEntryChange {
        LedgerEntryChange::State(ledger_entry(entry))
    }

    fn meta_xdr(per_operation_changes: Vec<Vec<LedgerEntryChange>>) -> String {
        let operations: Vec<stellar_xdr::curr::OperationMeta> = per_operation_changes
            .into_iter()
            .map(|changes| stellar_xdr::curr::OperationMeta {
                changes: stellar_xdr::curr::LedgerEntryChanges(
                    changes.try_into().expect("changes"),
                ),
            })
            .collect();

        TransactionMeta::V3(TransactionMetaV3 {
            ext: ExtensionPoint::V0,
            tx_changes_before: stellar_xdr::curr::LedgerEntryChanges(VecM::default()),
            operations: operations.try_into().expect("operation metas"),
            tx_changes_after: stellar_xdr::curr::LedgerEntryChanges(VecM::default()),
            soroban_meta: Some(SorobanTransactionMeta {
                ext: SorobanTransactionMetaExt::V0,
                events: VecM::default(),
                return_value: ScVal::Void,
                diagnostic_events: VecM::default(),
            }),
        })
        .to_xdr_base64()
        .expect("meta xdr")
    }

    fn tx_data(envelope: String, result: String, meta: String) -> Value {
        serde_json::json!({
            "hash": "causal-chain-test-tx",
            "ledger": 12345,
            "envelopeXdr": envelope,
            "resultXdr": result,
            "resultMetaXdr": meta,
        })
    }

    #[test]
    fn two_op_storage_dependency_builds_causal_chain() {
        // Operation 1 invokes contract A and writes its "state" key.
        let before = contract_data_entry(2, "state", ScVal::U32(1));
        let after = contract_data_entry(2, "state", ScVal::U32(2));
        // Operation 2 invokes contract B but reads contract A's "state" key.
        let read_state = contract_data_entry(2, "state", ScVal::U32(2));

        let envelope = envelope_xdr(vec![
            invoke_contract_operation(2, "set_state"),
            invoke_contract_operation(3, "get_state"),
        ]);
        let result = failed_result_xdr(vec![op_result(true), op_result(false)]);
        let meta = meta_xdr(vec![
            vec![
                state_change(&before),
                write_change(&after),
            ],
            vec![state_change(&read_state)],
        ]);

        let reports = MultiOpDecoder::new()
            .decode_transaction(&tx_data(envelope, result, meta))
            .expect("decode transaction");

        assert_eq!(reports.len(), 2);

        let failing = &reports[1];
        let chain = failing
            .causal_chain
            .as_ref()
            .expect("failing operation carries a causal chain");
        assert_eq!(chain.len(), 1);
        assert_eq!(chain[0].from_op, 0);
        assert_eq!(chain[0].to_op, 1);
        assert!(chain[0].storage_key.contains("state"));
        assert!(chain[0].description.contains("Trapped"));

        assert!(!failing.root_causes.is_empty());
        assert!(
            failing.root_causes[0]
                .description
                .contains("operation 1/2"),
            "root cause must reference the earliest operation: {}",
            failing.root_causes[0].description
        );
        assert!(
            failing.root_causes[0].description.contains("operation 2/2"),
            "root cause must also name the failing operation: {}",
            failing.root_causes[0].description
        );
        assert!(
            failing.detailed_explanation.contains("Cross-operation causal chain"),
            "explanation must surface the chain"
        );

        let source = &reports[0];
        assert!(
            source.causal_chain.is_some(),
            "the writing operation also surfaces the chain"
        );
    }

    #[test]
    fn three_op_chain_links_every_edge() {
        let state_before = contract_data_entry(2, "state", ScVal::U32(1));
        let state_after = contract_data_entry(2, "state", ScVal::U32(2));
        let counter_created = contract_data_entry(4, "counter", ScVal::U32(0));
        let counter_read = contract_data_entry(4, "counter", ScVal::U32(0));

        let envelope = envelope_xdr(vec![
            invoke_contract_operation(2, "set_state"),
            invoke_contract_operation(3, "consume_state"),
            invoke_contract_operation(5, "consume_counter"),
        ]);
        let result = failed_result_xdr(vec![
            op_result(true),
            op_result(false),
            op_result(false),
        ]);
        let meta = meta_xdr(vec![
            vec![
                state_change(&state_before),
                write_change(&state_after),
            ],
            vec![
                state_change(&state_after),
                LedgerEntryChange::Created(ledger_entry(&counter_created)),
            ],
            vec![state_change(&counter_read)],
        ]);

        let reports = MultiOpDecoder::new()
            .decode_transaction(&tx_data(envelope, result, meta))
            .expect("decode transaction");

        assert_eq!(reports.len(), 3);

        let middle = reports[1]
            .causal_chain
            .as_ref()
            .expect("middle operation carries both chain edges");
        assert_eq!(middle.len(), 2);

        let last = reports[2]
            .causal_chain
            .as_ref()
            .expect("last operation carries its chain edge");
        assert_eq!(last.len(), 1);
        assert_eq!((last[0].from_op, last[0].to_op), (1, 2));
        assert!(last[0].storage_key.contains("counter"));

        assert!(
            reports[2].root_causes[0]
                .description
                .contains("operation 2/3"),
            "root cause must reference the earliest linked operation: {}",
            reports[2].root_causes[0].description
        );
    }

    #[test]
    fn independent_failures_produce_no_causal_chain() {
        let unrelated_write = contract_data_entry(2, "state", ScVal::U32(2));
        let unrelated_read = contract_data_entry(4, "other", ScVal::U32(2));

        let envelope = envelope_xdr(vec![
            invoke_contract_operation(2, "set_state"),
            invoke_contract_operation(3, "unrelated"),
        ]);
        let result = failed_result_xdr(vec![op_result(false), op_result(false)]);
        let meta = meta_xdr(vec![
            vec![write_change(&unrelated_write)],
            vec![state_change(&unrelated_read)],
        ]);

        let reports = MultiOpDecoder::new()
            .decode_transaction(&tx_data(envelope, result, meta))
            .expect("decode transaction");

        assert_eq!(reports.len(), 2);
        for report in &reports {
            assert!(
                report.causal_chain.is_none(),
                "independent failures must not be linked"
            );
            assert!(
                !report
                    .detailed_explanation
                    .contains("Cross-operation causal chain")
            );
        }
    }

    #[test]
    fn single_operation_transaction_keeps_null_causal_chain() {
        let before = contract_data_entry(2, "state", ScVal::U32(1));
        let after = contract_data_entry(2, "state", ScVal::U32(2));

        let envelope = envelope_xdr(vec![invoke_contract_operation(2, "set_state")]);
        let result = failed_result_xdr(vec![op_result(false)]);
        let meta = meta_xdr(vec![vec![
            state_change(&before),
            write_change(&after),
        ]]);

        let reports = MultiOpDecoder::new()
            .decode_transaction(&tx_data(envelope, result, meta))
            .expect("decode transaction");

        assert_eq!(reports.len(), 1);
        let report = &reports[0];
        assert!(report.causal_chain.is_none());
        assert!(
            report
                .root_causes
                .iter()
                .all(|cause| !cause.description.contains("Root cause originates")),
            "single-operation failures must not gain a cross-operation root cause"
        );

        let serialized = serde_json::to_value(report).expect("serialize report");
        assert!(
            serialized.get("causal_chain").is_some_and(Value::is_null),
            "causal_chain must serialize as null for single-operation transactions"
        );
    }
}

fn decode_required_xdr<T: XdrCodec>(tx_data: &Value, field: &'static str) -> GratResult<T> {
    let value = tx_data
        .get(field)
        .and_then(Value::as_str)
        .ok_or_else(|| GratError::Internal(format!("Missing {field} in transaction data")))?;
    T::from_xdr_base64(value)
        .map_err(|error| GratError::Internal(format!("Failed to decode {field}: {error}")))
}

fn envelope_operations(envelope: &TransactionEnvelope) -> &[Operation] {
    match envelope {
        TransactionEnvelope::TxV0(envelope) => envelope.tx.operations.as_ref(),
        TransactionEnvelope::Tx(envelope) => envelope.tx.operations.as_ref(),
        TransactionEnvelope::TxFeeBump(envelope) => match &envelope.tx.inner_tx {
            FeeBumpTransactionInnerTx::Tx(envelope) => envelope.tx.operations.as_ref(),
        },
    }
}

fn transaction_result_set(result: &TransactionResultResult) -> TransactionResultSet<'_> {
    match result {
        TransactionResultResult::TxSuccess(results) => TransactionResultSet {
            operation_results: results.as_ref(),
            transaction_failure: None,
            committed: true,
        },
        TransactionResultResult::TxFailed(results) => TransactionResultSet {
            operation_results: results.as_ref(),
            transaction_failure: Some("TxFailed"),
            committed: false,
        },
        TransactionResultResult::TxFeeBumpInnerSuccess(pair)
        | TransactionResultResult::TxFeeBumpInnerFailed(pair) => {
            inner_transaction_result_set(&pair.result.result)
        }
        result => TransactionResultSet {
            operation_results: &[],
            transaction_failure: Some(result.name()),
            committed: false,
        },
    }
}

fn inner_transaction_result_set(result: &InnerTransactionResultResult) -> TransactionResultSet<'_> {
    match result {
        InnerTransactionResultResult::TxSuccess(results) => TransactionResultSet {
            operation_results: results.as_ref(),
            transaction_failure: None,
            committed: true,
        },
        InnerTransactionResultResult::TxFailed(results) => TransactionResultSet {
            operation_results: results.as_ref(),
            transaction_failure: Some("TxFailed"),
            committed: false,
        },
        result => TransactionResultSet {
            operation_results: &[],
            transaction_failure: Some(result.name()),
            committed: false,
        },
    }
}

fn resource_summary(
    resources: &crate::decode::resource_analyzer::TransactionResultMeta,
) -> crate::types::report::ResourceSummary {
    crate::types::report::ResourceSummary {
        cpu_instructions_used: resources.resources_consumed.cpu_instructions,
        cpu_instructions_limit: resources.resources_allocated.cpu_instructions,
        memory_bytes_used: resources.resources_consumed.memory_bytes,
        memory_bytes_limit: resources.resources_allocated.memory_bytes,
        read_bytes: resources.resources_consumed.read_bytes,
        read_bytes_limit: resources.resources_allocated.read_bytes,
        write_bytes: resources.resources_consumed.write_bytes,
    }
}

fn decode_operation_result(
    operation: &Operation,
    result: Option<&OperationResult>,
    transaction_failure: Option<&str>,
) -> DecodedOperationResult {
    let default_category = if is_soroban_operation(operation) {
        "Soroban"
    } else {
        "ClassicStellar"
    };
    let Some(result) = result else {
        return DecodedOperationResult {
            success: false,
            attempted: false,
            category: default_category.to_string(),
            code: transaction_failure
                .unwrap_or("MissingOperationResult")
                .to_string(),
        };
    };
    match result {
        OperationResult::OpInner(inner) if inner.name() != operation.body.name() => {
            DecodedOperationResult {
                success: false,
                attempted: true,
                category: "Xdr".into(),
                code: "OperationResultTypeMismatch".into(),
            }
        }
        OperationResult::OpInner(inner) => {
            let code = inner_result_code(inner).unwrap_or_else(|| "UnknownResult".into());
            DecodedOperationResult {
                success: code == "Success",
                attempted: true,
                category: result_category(operation, &code).into(),
                code,
            }
        }
        error => DecodedOperationResult {
            success: false,
            attempted: true,
            category: default_category.into(),
            code: error.name().into(),
        },
    }
}

fn result_category(operation: &Operation, code: &str) -> &'static str {
    if !is_soroban_operation(operation) {
        return "ClassicStellar";
    }
    match code {
        "ResourceLimitExceeded" => "Budget",
        "EntryArchived" => "Storage",
        "Malformed" | "InsufficientRefundableFee" => "Context",
        _ => "Soroban",
    }
}

fn inner_result_code(result: &OperationResultTr) -> Option<String> {
    let serialized = serde_json::to_value(result).ok()?;
    let payload = match serialized {
        Value::Object(map) => map.into_iter().next()?.1,
        _ => return None,
    };
    let name = match payload {
        Value::String(name) => name,
        Value::Object(map) => map.into_iter().next()?.0,
        _ => return None,
    };
    Some(to_pascal_case(&name))
}

fn to_pascal_case(value: &str) -> String {
    let mut output = String::new();
    for part in value.split('_') {
        let mut chars = part.chars();
        if let Some(first) = chars.next() {
            output.extend(first.to_uppercase());
            output.extend(chars);
        }
    }
    output
}

fn extract_xdr_arguments<T: Serialize>(value: &T) -> Vec<String> {
    let Ok(serialized) = serde_json::to_value(value) else {
        return Vec::new();
    };
    let payload = match serialized {
        Value::String(_) => return Vec::new(),
        Value::Object(map) if map.len() == 1 => map.into_iter().next().map(|entry| entry.1),
        value => Some(value),
    };
    match payload {
        Some(Value::Object(fields)) => fields
            .into_iter()
            .map(|(name, value)| format!("{name}: {}", compact_json(&value)))
            .collect(),
        Some(Value::Null) | None => Vec::new(),
        Some(value) => vec![compact_json(&value)],
    }
}

fn compact_json(value: &Value) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| value.to_string())
}

fn format_scval(value: &ScVal) -> String {
    compact_json(&crate::decode::scval_to_json(value, None))
}

fn is_soroban_operation(operation: &Operation) -> bool {
    matches!(
        operation.body,
        OperationBody::InvokeHostFunction(_)
            | OperationBody::ExtendFootprintTtl(_)
            | OperationBody::RestoreFootprint(_)
    )
}

fn is_invoke_contract(operation: &Operation) -> bool {
    matches!(operation.body, OperationBody::InvokeHostFunction(ref invoke)
        if matches!(invoke.host_function, HostFunction::InvokeContract(_)))
}

fn single_invoke_contract_index(operations: &[Operation]) -> Option<usize> {
    let mut indexes = operations
        .iter()
        .enumerate()
        .filter_map(|(index, operation)| is_invoke_contract(operation).then_some(index));
    let only = indexes.next()?;
    indexes.next().is_none().then_some(only)
}

fn decode_transaction_meta(tx_data: &Value) -> GratResult<Option<TransactionMeta>> {
    let Some(xdr) = tx_data.get("resultMetaXdr").and_then(Value::as_str) else {
        return Ok(None);
    };
    let meta = TransactionMeta::from_xdr_base64(xdr)
        .map_err(|error| GratError::Internal(format!("Failed to decode resultMetaXdr: {error}")))?;
    Ok(Some(meta))
}

fn soroban_meta_of(meta: &TransactionMeta) -> Option<&SorobanTransactionMeta> {
    match meta {
        TransactionMeta::V3(v3) => v3.soroban_meta.as_ref(),
        TransactionMeta::V0(_) | TransactionMeta::V1(_) | TransactionMeta::V2(_) => None,
    }
}

/// Per-operation ledger-entry changes, aligned with the envelope by index.
///
/// Only `TransactionMeta::V3` records changes per operation; older meta
/// versions contribute no change sets, and missing operation metas leave that
/// operation's footprint empty rather than shifting later operations.
fn operation_change_sets(
    meta: Option<&TransactionMeta>,
    operation_count: usize,
) -> Vec<Vec<LedgerEntryChange>> {
    let mut sets = vec![Vec::new(); operation_count];
    let Some(TransactionMeta::V3(v3)) = meta else {
        return sets;
    };
    for (index, operation_meta) in v3.operations.iter().enumerate() {
        if let Some(target) = sets.get_mut(index) {
            *target = operation_meta.changes.0.as_ref().to_vec();
        }
    }
    sets
}

/// Contracts that must authorize a given operation, from its auth entries.
fn auth_contract_addresses(operation: &Operation) -> Vec<String> {
    let OperationBody::InvokeHostFunction(invoke) = &operation.body else {
        return Vec::new();
    };
    let mut contracts = Vec::new();
    for entry in invoke.auth.iter() {
        let chain = crate::decode::auth::AuthChain::from_entry(entry);
        contracts.extend(
            chain
                .invocations
                .iter()
                .filter_map(|invocation| invocation.contract.clone()),
        );
        if let crate::decode::auth::AuthCredential::Address(credentials) = &chain.credential {
            if let Some(contract_id) = &credentials.contract_id {
                contracts.push(contract_id.clone());
            }
        }
    }
    contracts
}

/// Attach the cross-operation causal chain to every report it involves.
///
/// Each involved report carries the links it participates in (so both ends of
/// a chain surface it), every involved report's explanation names the chain,
/// and the failing operation's root cause is rewritten to reference the
/// earliest operation in the chain instead of only the operation that failed.
fn attach_causal_chains(reports: &mut [DiagnosticReport], links: &[CausalLink]) {
    if links.is_empty() {
        return;
    }
    let count = reports.len();
    let chain_trace = links
        .iter()
        .map(|link| {
            format!(
                "operation {} -> operation {} via {}",
                link.from_op + 1,
                link.to_op + 1,
                link.storage_key
            )
        })
        .collect::<Vec<_>>()
        .join("; ");

    for (index, report) in reports.iter_mut().enumerate() {
        let involved: Vec<CausalLink> = links
            .iter()
            .filter(|link| link.from_op == index || link.to_op == index)
            .cloned()
            .collect();
        if involved.is_empty() {
            continue;
        }
        report.causal_chain = Some(involved);
        report
            .detailed_explanation
            .push_str(&format!("\nCross-operation causal chain: {chain_trace}."));

        let incoming: Vec<&CausalLink> = links
            .iter()
            .filter(|link| link.to_op == index)
            .collect();
        if !incoming.is_empty() && matches!(report.severity, Severity::Error) {
            let earliest = incoming
                .iter()
                .map(|link| link.from_op)
                .min()
                .unwrap_or(index);
            let link = incoming
                .iter()
                .find(|link| link.from_op == earliest)
                .expect("link for earliest source operation");
            report.root_causes.insert(
                0,
                RootCause {
                    description: format!(
                        "Root cause originates in operation {}/{count}, which modified {}; \
                         operation {}/{count} failed with error code {} as a consequence.",
                        earliest + 1,
                        link.storage_key,
                        index + 1,
                        report.error_name,
                    ),
                    likelihood: "high".to_string(),
                },
            );
        } else if incoming.is_empty()
            && links.iter().any(|link| link.from_op == index && link.to_op != index)
        {
            report.detailed_explanation.push_str(
                " Its state change contributed to the later failure recorded in the causal chain.",
            );
        }
    }
}

fn partition_diagnostic_events(
    events: &[DiagnosticEvent],
    operations: &[Operation],
) -> Vec<Vec<DiagnosticEvent>> {
    let mut partitions = vec![Vec::new(); operations.len()];
    if events.is_empty() {
        return partitions;
    }
    let invokes: Vec<usize> = operations
        .iter()
        .enumerate()
        .filter_map(|(i, operation)| is_invoke_contract(operation).then_some(i))
        .collect();
    let soroban: Vec<usize> = operations
        .iter()
        .enumerate()
        .filter_map(|(i, operation)| is_soroban_operation(operation).then_some(i))
        .collect();
    if soroban.len() == 1 {
        partitions[soroban[0]] = events.to_vec();
        return partitions;
    }

    let mut depth = 0usize;
    let mut cursor = 0usize;
    let mut active = None;
    for event in events {
        if diagnostic_event_has_topic(event, is_call_topic) {
            if depth == 0 {
                active = invokes.get(cursor).copied();
                if active.is_some() {
                    cursor += 1;
                }
            }
            depth += 1;
        }
        if let Some(index) = active {
            partitions[index].push(event.clone());
        }
        if diagnostic_event_has_topic(event, is_return_topic) {
            depth = depth.saturating_sub(1);
            if depth == 0 {
                active = None;
            }
        }
    }
    partitions
}

fn diagnostic_event_has_topic(event: &DiagnosticEvent, predicate: fn(&str) -> bool) -> bool {
    #[allow(irrefutable_let_patterns)]
    if let ContractEventBody::V0(body) = &event.event.body {
        return body.topics.iter().any(|topic| match topic {
            ScVal::Symbol(value) => predicate(&value.to_string()),
            ScVal::String(value) => predicate(&value.to_string()),
            _ => false,
        });
    }
    false
}

fn is_call_topic(value: &str) -> bool {
    matches!(
        value.to_ascii_lowercase().as_str(),
        "fn_call" | "function_call" | "call"
    )
}

fn is_return_topic(value: &str) -> bool {
    matches!(
        value.to_ascii_lowercase().as_str(),
        "fn_return" | "function_return" | "return"
    )
}

fn return_value_from_events(events: &[DiagnosticEvent]) -> Option<&ScVal> {
    events.iter().rev().find_map(|event| {
        if !diagnostic_event_has_topic(event, is_return_topic) {
            return None;
        }
        #[allow(irrefutable_let_patterns)]
        let ContractEventBody::V0(body) = &event.event.body;
        Some(&body.data)
    })
}

fn partition_contract_events(
    events: &[ContractEvent],
    operations: &[Operation],
) -> Vec<Vec<ContractEvent>> {
    let mut partitions = vec![Vec::new(); operations.len()];
    if events.is_empty() {
        return partitions;
    }
    let soroban: Vec<usize> = operations
        .iter()
        .enumerate()
        .filter_map(|(i, operation)| is_soroban_operation(operation).then_some(i))
        .collect();
    if soroban.len() == 1 {
        partitions[soroban[0]] = events.to_vec();
        return partitions;
    }
    for event in events {
        let Some(contract_id) = event.contract_id.as_ref() else {
            continue;
        };
        for (index, operation) in operations.iter().enumerate() {
            if invoked_contract_id(operation).is_some_and(|target| target == contract_id) {
                partitions[index].push(event.clone());
                break;
            }
        }
    }
    partitions
}

fn invoked_contract_id(operation: &Operation) -> Option<&stellar_xdr::curr::Hash> {
    let OperationBody::InvokeHostFunction(invoke) = &operation.body else {
        return None;
    };
    let HostFunction::InvokeContract(args) = &invoke.host_function else {
        return None;
    };
    match &args.contract_address {
        ScAddress::Contract(contract_id) => Some(contract_id),
        ScAddress::Account(_) => None,
    }
}

#[allow(clippy::too_many_arguments)]
fn build_operation_report(
    tx_data: &Value,
    count: usize,
    index: usize,
    operation: &Operation,
    decoded: DecodedOperation,
    result: DecodedOperationResult,
    transaction_committed: bool,
    diagnostics: &[DiagnosticEvent],
    events: &[ContractEvent],
    resources: &crate::decode::resource_analyzer::TransactionResultMeta,
    fee: crate::types::report::FeeBreakdown,
    resource_summary: crate::types::report::ResourceSummary,
) -> DiagnosticReport {
    let committed = transaction_committed && result.success;
    let outcome = if committed {
        "succeeded"
    } else if result.success {
        "was rolled back"
    } else if result.attempted {
        "failed"
    } else {
        "was not executed"
    };
    let mut report = DiagnosticReport::new(
        &result.category,
        0,
        &result.code,
        &format!(
            "Operation {}/{} ({}) {}",
            index + 1,
            count,
            decoded.operation_name,
            outcome
        ),
    );
    report.severity = if committed {
        Severity::Info
    } else if result.success {
        Severity::Warning
    } else {
        Severity::Error
    };
    report.operation_index = Some(index);
    report.operation_count = Some(count);
    report.detailed_explanation = operation_explanation(
        index,
        count,
        &decoded.operation_name,
        &result,
        transaction_committed,
    );
    report.transaction_context = Some(crate::types::report::TransactionContext {
        tx_hash: tx_data
            .get("hash")
            .and_then(Value::as_str)
            .unwrap_or("unknown")
            .to_string(),
        ledger_sequence: tx_data.get("ledger").and_then(Value::as_u64).unwrap_or(0) as u32,
        function_name: Some(decoded.display_name),
        arguments: decoded.arguments,
        return_value: decoded.return_value,
        fee,
        resources: resource_summary,
        operation_index: Some(index),
        operation_count: Some(count),
    });
    enrich_operation_report(
        &mut report,
        tx_data,
        operation,
        &result,
        diagnostics,
        events,
        resources,
        index,
    );
    report
}

#[allow(clippy::too_many_arguments)]
fn enrich_operation_report(
    report: &mut DiagnosticReport,
    tx_data: &Value,
    operation: &Operation,
    result: &DecodedOperationResult,
    diagnostics: &[DiagnosticEvent],
    events: &[ContractEvent],
    _resources: &crate::decode::resource_analyzer::TransactionResultMeta,
    index: usize,
) {
    if !diagnostics.is_empty() {
        let encoded: Vec<String> = diagnostics
            .iter()
            .filter_map(|event| event.to_xdr_base64().ok())
            .collect();
        let data = serde_json::json!({
            "diagnosticEventsXdr": encoded,
            "hash": tx_data.get("hash"),
            "ledger": tx_data.get("ledger"),
        });
        let _ = crate::decode::diagnostic::enrich_report(report, &data);
    }
    if is_soroban_operation(operation) && !result.success {
        crate::decode::resource_analyzer::enrich_report(report, tx_data);
    }
    let function_name = report
        .transaction_context
        .as_ref()
        .and_then(|context| context.function_name.clone());
    report.cross_contract_attribution = failure_attribution(events, function_name, index);
}

fn failure_attribution(
    events: &[ContractEvent],
    function_name: Option<String>,
    index: usize,
) -> Option<crate::types::report::FailureAttribution> {
    let contract_id = events.iter().find_map(|event| event.contract_id.as_ref())?;
    Some(crate::types::report::FailureAttribution {
        contract_address: contract_id
            .0
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect(),
        function_name,
        call_depth: 0,
        origin_description: format!("Operation {}", index + 1),
    })
}

fn operation_explanation(
    index: usize,
    count: usize,
    name: &str,
    result: &DecodedOperationResult,
    transaction_committed: bool,
) -> String {
    let mut explanation = format!(
        "Operation {}/{} is a {} operation. Its XDR result is {}.",
        index + 1,
        count,
        name,
        result.code,
    );
    if result.success && !transaction_committed {
        explanation.push_str(
            " The operation-level result was successful, but its effects were rolled back because the atomic transaction failed.",
        );
    } else if !result.attempted {
        explanation.push_str(" The transaction failed before this operation was executed.");
    }
    explanation
}

pub async fn decode_transaction_with_op_filter(
    tx_hash: &str,
    network: &NetworkConfig,
    op_index: Option<usize>,
) -> GratResult<Vec<DiagnosticReport>> {
    let rpc = SorobanRpcClient::new(network);
    let tx_data = rpc.get_transaction(tx_hash).await?;
    let tx_json =
        serde_json::to_value(&tx_data).map_err(|error| GratError::Internal(error.to_string()))?;
    let reports = MultiOpDecoder::new().decode_transaction(&tx_json)?;
    match op_index {
        Some(index) => reports
            .get(index)
            .cloned()
            .map(|report| vec![report])
            .ok_or_else(|| {
                GratError::Internal(format!(
                    "Operation index {index} is out of range for a transaction with {} operations",
                    reports.len(),
                ))
            }),
        None => Ok(reports),
    }
}

impl MultiOpDecoder {
    fn decode_operation(
        &self,
        operation: &Operation,
        return_value: Option<&ScVal>,
    ) -> DecodedOperation {
        decode_operation_payload(&self.function_call_decoder, operation, return_value)
    }
}
