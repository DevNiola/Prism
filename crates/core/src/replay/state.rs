use crate::error::{GratError, GratResult};
use crate::types::config::NetworkConfig;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use stellar_xdr::curr::{
    AccountId, ConfigSettingEntry, ConfigSettingId, ContractCostParams,
    FeeBumpTransactionInnerTx, InvokeHostFunctionOp, LedgerEntry, LedgerEntryData, LedgerKey,
    LedgerKeyConfigSetting, Limits, MuxedAccount, OperationBody, PublicKey, ReadXdr,
    StateArchivalSettings, Transaction, TransactionEnvelope, TransactionExt,
    TransactionV1Envelope, WriteXdr,
};

/// Everything the sandbox needs, beyond raw ledger entries, to actually invoke
/// the transaction's host function through `soroban-env-host`.
///
/// All XDR payloads are pre-encoded (rather than kept as typed values) because
/// that's the shape `soroban_env_host::e2e_invoke::invoke_host_function_with_trace_hook`
/// consumes directly — encoding here means the sandbox never has to re-derive it.
#[derive(Debug, Clone)]
pub struct InvocationInput {
    pub host_function_xdr: Vec<u8>,
    pub resources_xdr: Vec<u8>,
    pub source_account_xdr: Vec<u8>,
    pub auth_entries_xdr: Vec<Vec<u8>>,

    /// base64(LedgerKey XDR) for every key in the transaction's declared footprint.
    pub read_only_keys: Vec<String>,
    pub read_write_keys: Vec<String>,

    /// base64(LedgerKey XDR) -> live-until ledger, for footprint keys that carry a TTL.
    pub ttl_by_key: HashMap<String, u32>,

    pub cpu_cost_params: ContractCostParams,
    pub mem_cost_params: ContractCostParams,

    pub network_id: [u8; 32],
    pub protocol_version: u32,
    pub timestamp: u64,
    pub base_reserve: u32,
    pub min_temp_entry_ttl: u32,
    pub min_persistent_entry_ttl: u32,
    pub max_entry_ttl: u32,

    /// The instruction budget the transaction itself was allowed to consume at
    /// consensus time; reused as the replay CPU ceiling so a successful mainnet
    /// transaction never gets cut short here.
    pub cpu_instructions_limit: u64,
}

#[derive(Debug, Clone)]
pub struct LedgerState {
    pub ledger_sequence: u32,

    /// base64(LedgerKey XDR) -> raw LedgerEntry XDR bytes, for every footprint
    /// key that currently exists in the ledger.
    pub entries: HashMap<String, Vec<u8>>,

    pub reconstruction_path: ReconstructionPath,

    pub invocation: InvocationInput,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReconstructionPath {
    HotPath,

    ColdPath,
}

const HOT_PATH_THRESHOLD: u32 = 50_000;

/// Stellar's network base reserve (in stroops) has been unchanged since genesis
/// on every public network; it isn't exposed via a soroban-rpc ledger-entry
/// lookup, so it's a documented constant rather than a network round-trip.
const BASE_RESERVE_STROOPS: u32 = 5_000_000;

pub async fn reconstruct_state(tx_hash: &str, network: &NetworkConfig) -> GratResult<LedgerState> {
    let rpc = crate::rpc::SorobanRpcClient::new(network);

    let tx_data = rpc.get_transaction(tx_hash).await?;
    let tx_ledger = tx_data
        .ledger
        .ok_or_else(|| GratError::ReplayError("Cannot determine transaction ledger".to_string()))?;

    let latest: serde_json::Value = rpc.get_latest_ledger().await?;
    let latest_ledger = latest
        .get("sequence")
        .and_then(serde_json::Value::as_u64)
        .unwrap_or(0) as u32;
    let protocol_version = parse_protocol_version(latest.get("protocolVersion"));

    let age = latest_ledger.saturating_sub(tx_ledger);

    if age <= HOT_PATH_THRESHOLD {
        tracing::info!("Using hot path (RPC) for ledger {tx_ledger} (age: {age} ledgers)");
        reconstruct_hot_path(tx_ledger, protocol_version, &tx_data, &rpc, network).await
    } else {
        tracing::info!("Using cold path (archive) for ledger {tx_ledger} (age: {age} ledgers)");
        reconstruct_cold_path(tx_hash, &tx_data, tx_ledger, network).await
    }
}

fn parse_protocol_version(value: Option<&serde_json::Value>) -> u32 {
    value
        .and_then(|v| {
            v.as_u64()
                .or_else(|| v.as_str().and_then(|s| s.parse::<u64>().ok()))
        })
        .unwrap_or(0) as u32
}

#[allow(clippy::too_many_lines)]
async fn reconstruct_hot_path(
    ledger_sequence: u32,
    protocol_version: u32,
    tx_data: &crate::rpc::client::GetTransactionResponse,
    rpc: &crate::rpc::SorobanRpcClient,
    network: &NetworkConfig,
) -> GratResult<LedgerState> {
    let envelope_xdr = tx_data.envelope_xdr.as_deref().ok_or_else(|| {
        GratError::ReplayError("Transaction envelope XDR is missing from getTransaction".into())
    })?;
    let envelope_bytes =
        STANDARD
            .decode(envelope_xdr)
            .map_err(|e| GratError::XdrDecodingFailed {
                type_name: "TransactionEnvelope",
                reason: format!("invalid base64: {e}"),
            })?;
    let envelope = TransactionEnvelope::from_xdr(&envelope_bytes, Limits::none()).map_err(|e| {
        GratError::XdrDecodingFailed {
            type_name: "TransactionEnvelope",
            reason: e.to_string(),
        }
    })?;

    let tx = extract_transaction(&envelope)?;
    let invoke_op = extract_invoke_host_function_op(tx)?;

    let soroban_data = match &tx.ext {
        TransactionExt::V1(data) => data,
        TransactionExt::V0 => {
            return Err(GratError::ReplayError(
                "Transaction has no Soroban resource data attached".to_string(),
            ))
        }
    };

    let read_only_keys = encode_keys(soroban_data.resources.footprint.read_only.iter())?;
    let read_write_keys = encode_keys(soroban_data.resources.footprint.read_write.iter())?;

    let cpu_cost_key = config_setting_key(ConfigSettingId::ContractCostParamsCpuInstructions);
    let mem_cost_key = config_setting_key(ConfigSettingId::ContractCostParamsMemoryBytes);
    let archival_key = config_setting_key(ConfigSettingId::StateArchival);
    let cpu_cost_key_b64 = encode_key(&cpu_cost_key)?;
    let mem_cost_key_b64 = encode_key(&mem_cost_key)?;
    let archival_key_b64 = encode_key(&archival_key)?;

    let mut all_keys = read_only_keys.clone();
    all_keys.extend(read_write_keys.iter().cloned());
    all_keys.push(cpu_cost_key_b64.clone());
    all_keys.push(mem_cost_key_b64.clone());
    all_keys.push(archival_key_b64.clone());

    let response = rpc.get_ledger_entries(&all_keys).await?;
    let entries_json = response
        .get("entries")
        .and_then(serde_json::Value::as_array)
        .ok_or_else(|| {
            GratError::ReplayError("getLedgerEntries response is missing an entries array".into())
        })?;

    let mut entries: HashMap<String, Vec<u8>> = HashMap::new();
    let mut ttl_by_key: HashMap<String, u32> = HashMap::new();
    let mut cpu_cost_params: Option<ContractCostParams> = None;
    let mut mem_cost_params: Option<ContractCostParams> = None;
    let mut archival_settings: Option<StateArchivalSettings> = None;

    for entry_json in entries_json {
        let key_b64 = entry_json.get("key").and_then(serde_json::Value::as_str);
        let xdr_b64 = entry_json
            .get("xdr")
            .and_then(serde_json::Value::as_str)
            .ok_or_else(|| {
                GratError::ReplayError("getLedgerEntries entry is missing its xdr field".into())
            })?;
        let entry_bytes = STANDARD
            .decode(xdr_b64)
            .map_err(|e| GratError::XdrDecodingFailed {
                type_name: "LedgerEntry",
                reason: format!("invalid base64: {e}"),
            })?;

        let key_b64 = key_b64.ok_or_else(|| {
            GratError::ReplayError(
                "getLedgerEntries entry is missing its key field — RPC node is too old to \
                 support replay"
                    .to_string(),
            )
        })?;

        let ledger_entry = LedgerEntry::from_xdr(&entry_bytes, Limits::none()).map_err(|e| {
            GratError::XdrDecodingFailed {
                type_name: "LedgerEntry",
                reason: e.to_string(),
            }
        })?;

        if key_b64 == cpu_cost_key_b64 {
            if let LedgerEntryData::ConfigSetting(
                ConfigSettingEntry::ContractCostParamsCpuInstructions(p),
            ) = ledger_entry.data
            {
                cpu_cost_params = Some(p);
            }
        } else if key_b64 == mem_cost_key_b64 {
            if let LedgerEntryData::ConfigSetting(
                ConfigSettingEntry::ContractCostParamsMemoryBytes(p),
            ) = ledger_entry.data
            {
                mem_cost_params = Some(p);
            }
        } else if key_b64 == archival_key_b64 {
            if let LedgerEntryData::ConfigSetting(ConfigSettingEntry::StateArchival(s)) =
                ledger_entry.data
            {
                archival_settings = Some(s);
            }
        } else {
            if let Some(live_until) = entry_json
                .get("liveUntilLedgerSeq")
                .and_then(serde_json::Value::as_u64)
            {
                ttl_by_key.insert(key_b64.to_string(), live_until as u32);
            }
            entries.insert(key_b64.to_string(), entry_bytes);
        }
    }

    let cpu_cost_params = cpu_cost_params.ok_or_else(|| {
        GratError::ReplayError(
            "Network CPU cost parameters are unavailable — cannot build an execution budget"
                .to_string(),
        )
    })?;
    let mem_cost_params = mem_cost_params.ok_or_else(|| {
        GratError::ReplayError(
            "Network memory cost parameters are unavailable — cannot build an execution budget"
                .to_string(),
        )
    })?;
    let archival_settings = archival_settings.ok_or_else(|| {
        GratError::ReplayError(
            "Network state-archival settings are unavailable — cannot determine entry TTLs"
                .to_string(),
        )
    })?;

    let source_account = muxed_account_to_account_id(&tx.source_account);
    let host_function_xdr = encode_xdr(&invoke_op.host_function, "HostFunction")?;
    let resources_xdr = encode_xdr(&soroban_data.resources, "SorobanResources")?;
    let source_account_xdr = encode_xdr(&source_account, "AccountId")?;
    let auth_entries_xdr = invoke_op
        .auth
        .iter()
        .map(|a| encode_xdr(a, "SorobanAuthorizationEntry"))
        .collect::<GratResult<Vec<_>>>()?;

    let network_id: [u8; 32] = Sha256::digest(network.network_passphrase.as_bytes()).into();

    // The exact close time of the historical ledger isn't exposed by
    // getTransaction; the latest ledger's close time is used as a documented
    // approximation (only observable difference for time-sensitive contract
    // logic within the hot-path recency window).
    let timestamp = tx_data.latest_ledger_close_time.unwrap_or(0);

    Ok(LedgerState {
        ledger_sequence,
        entries,
        reconstruction_path: ReconstructionPath::HotPath,
        invocation: InvocationInput {
            host_function_xdr,
            resources_xdr,
            source_account_xdr,
            auth_entries_xdr,
            read_only_keys,
            read_write_keys,
            ttl_by_key,
            cpu_cost_params,
            mem_cost_params,
            network_id,
            protocol_version,
            timestamp,
            base_reserve: BASE_RESERVE_STROOPS,
            min_temp_entry_ttl: archival_settings.min_temporary_ttl,
            min_persistent_entry_ttl: archival_settings.min_persistent_ttl,
            max_entry_ttl: archival_settings.max_entry_ttl,
            cpu_instructions_limit: u64::from(soroban_data.resources.instructions),
        },
    })
}

/// Reconstruct ledger state for a transaction that is beyond the RPC retention
/// window by fetching from Stellar history archives.
///
/// # Design
///
/// 1. **Envelope** – taken from the RPC `getTransaction` response when present;
///    otherwise located in the checkpoint's `transactions` file by scanning all
///    envelopes and matching by SHA-256 hash.
/// 2. **Ledger entries** – fetched from the checkpoint bucket file for the
///    transaction's ledger via [`ArchiveClient::scan_buckets_for_keys`].
/// 3. **Config settings** (CPU/mem cost params, state-archival settings) –
///    also fetched from the same checkpoint bucket.
/// 4. **Protocol version / timestamp** – derived from the checkpoint ledger
///    header; falls back to sensible defaults if the ledger file is missing.
///
/// # Memory
///
/// Only the bucket entries that match the transaction's footprint are retained
/// in memory; all other bucket entries are discarded as soon as they are read.
/// The footprint key count is bounded by the network's per-transaction footprint
/// limits (currently ≤ 128 read-only + 64 read-write keys), so the total
/// allocation is proportional to the footprint size, not the full bucket.
#[allow(clippy::too_many_lines)]
async fn reconstruct_cold_path(
    tx_hash: &str,
    tx_data: &crate::rpc::client::GetTransactionResponse,
    ledger_sequence: u32,
    network: &NetworkConfig,
) -> GratResult<LedgerState> {
    if network.archive_urls.is_empty() {
        return Err(GratError::ReplayError(format!(
            "No archive URLs are configured for network '{}'; cold-path replay of ledger \
             {ledger_sequence} requires at least one history archive",
            network.network
        )));
    }

    let archive = crate::archive::ArchiveClient::new(network)?;

    // --- Step 1: Obtain the transaction envelope. ---
    //
    // The RPC `getTransaction` response may still carry the envelope XDR even
    // for ledgers beyond the state retention window, because the transaction
    // history is indexed separately.  When it does, use it directly to avoid
    // an extra archive round-trip.  When it doesn't, scan the checkpoint's
    // transaction history file by computing SHA-256(envelope XDR) for each
    // candidate and comparing against the requested hash.

    let envelope_bytes = if let Some(xdr_b64) = &tx_data.envelope_xdr {
        STANDARD
            .decode(xdr_b64)
            .map_err(|e| GratError::XdrDecodingFailed {
                type_name: "TransactionEnvelope",
                reason: format!("invalid base64 from getTransaction: {e}"),
            })?
    } else {
        let hash_bytes = hex::decode(tx_hash).map_err(|e| {
            GratError::ReplayError(format!("invalid transaction hash '{tx_hash}': {e}"))
        })?;
        if hash_bytes.len() != 32 {
            return Err(GratError::ReplayError(format!(
                "transaction hash must be 32 bytes, got {}",
                hash_bytes.len()
            )));
        }
        let hash_arr: [u8; 32] = hash_bytes.try_into().unwrap();
        let archived = archive
            .find_transaction(&hash_arr, ledger_sequence)
            .await
            .map_err(|e| match e {
                GratError::ArchiveError(
                    crate::error::ArchiveErrorKind::FetchFailed { .. },
                ) => GratError::ArchiveError(
                    crate::error::ArchiveErrorKind::LedgerPruned {
                        ledger_sequence,
                        oldest_available: None,
                    },
                ),
                other => other,
            })?;
        archived.envelope_xdr
    };

    let envelope =
        TransactionEnvelope::from_xdr(&envelope_bytes, Limits::none()).map_err(|e| {
            GratError::XdrDecodingFailed {
                type_name: "TransactionEnvelope",
                reason: e.to_string(),
            }
        })?;

    let tx = extract_transaction(&envelope)?;
    let invoke_op = extract_invoke_host_function_op(tx)?;

    let soroban_data = match &tx.ext {
        TransactionExt::V1(data) => data,
        TransactionExt::V0 => {
            return Err(GratError::ReplayError(
                "Transaction has no Soroban resource data attached".to_string(),
            ))
        }
    };

    let read_only_keys = encode_keys(soroban_data.resources.footprint.read_only.iter())?;
    let read_write_keys = encode_keys(soroban_data.resources.footprint.read_write.iter())?;

    // --- Step 2: Decode all footprint keys so they can be passed to the bucket scanner. ---

    let all_footprint_key_b64s: Vec<String> = read_only_keys
        .iter()
        .chain(read_write_keys.iter())
        .cloned()
        .collect();

    let mut footprint_ledger_keys: Vec<LedgerKey> = Vec::with_capacity(all_footprint_key_b64s.len());
    for key_b64 in &all_footprint_key_b64s {
        let key_bytes = STANDARD
            .decode(key_b64)
            .map_err(|e| GratError::XdrDecodingFailed {
                type_name: "LedgerKey",
                reason: format!("invalid base64: {e}"),
            })?;
        let key = LedgerKey::from_xdr(&key_bytes, Limits::none()).map_err(|e| {
            GratError::XdrDecodingFailed {
                type_name: "LedgerKey",
                reason: e.to_string(),
            }
        })?;
        footprint_ledger_keys.push(key);
    }

    // Also fetch the three config settings we need.
    let cpu_cost_key = config_setting_key(ConfigSettingId::ContractCostParamsCpuInstructions);
    let mem_cost_key = config_setting_key(ConfigSettingId::ContractCostParamsMemoryBytes);
    let archival_key = config_setting_key(ConfigSettingId::StateArchival);
    let cpu_cost_key_b64 = encode_key(&cpu_cost_key)?;
    let mem_cost_key_b64 = encode_key(&mem_cost_key)?;
    let archival_key_b64 = encode_key(&archival_key)?;

    let mut all_keys_to_fetch = vec![
        cpu_cost_key.clone(),
        mem_cost_key.clone(),
        archival_key.clone(),
    ];
    all_keys_to_fetch.extend(footprint_ledger_keys.iter().cloned());

    // --- Step 3: Scan the checkpoint bucket for all required keys. ---

    let checkpoint_seq = crate::archive::get_checkpoint_seq(ledger_sequence);
    let bucket_entries = archive
        .scan_buckets_for_keys(checkpoint_seq, &all_keys_to_fetch)
        .await
        .map_err(|e| match e {
            GratError::ArchiveError(crate::error::ArchiveErrorKind::FetchFailed { .. }) => {
                GratError::ArchiveError(crate::error::ArchiveErrorKind::LedgerPruned {
                    ledger_sequence,
                    oldest_available: None,
                })
            }
            other => other,
        })?;

    // --- Step 4: Extract config settings from bucket results. ---

    let cpu_cost_params = extract_cpu_cost_params(&bucket_entries, &cpu_cost_key_b64)?;
    let mem_cost_params = extract_mem_cost_params(&bucket_entries, &mem_cost_key_b64)?;
    let archival_settings = extract_archival_settings(&bucket_entries, &archival_key_b64)?;

    // Footprint entries only — exclude config keys.
    let config_key_set: std::collections::HashSet<&str> = [
        cpu_cost_key_b64.as_str(),
        mem_cost_key_b64.as_str(),
        archival_key_b64.as_str(),
    ]
    .iter()
    .copied()
    .collect();

    let entries: HashMap<String, Vec<u8>> = bucket_entries
        .into_iter()
        .filter(|(k, _)| !config_key_set.contains(k.as_str()))
        .collect();

    // TTL entries are not stored in the classic bucket list.  Assign the
    // checkpoint sequence as a conservative TTL ceiling for every footprint key
    // so the sandbox never considers an entry expired during replay.
    let ttl_by_key: HashMap<String, u32> = all_footprint_key_b64s
        .iter()
        .map(|k| (k.clone(), checkpoint_seq))
        .collect();

    // --- Step 5: Derive protocol version and timestamp from the ledger header. ---
    //
    // Falls back to reasonable defaults if the checkpoint ledger file is
    // unavailable, logging a warning.  A protocol_version of 0 causes
    // soroban-env-host to use the latest version it was compiled against,
    // which is acceptable for replay purposes.

    let ledger_header_result = archive.get_ledger_header(ledger_sequence).await;
    let (protocol_version, timestamp) = match ledger_header_result {
        Ok(header) => (header.ledger_version, header.scp_value.close_time.0),
        Err(e) => {
            tracing::warn!(
                ledger_sequence,
                error = %e,
                "Could not fetch ledger header from archive; using defaults for protocol_version \
                 and timestamp"
            );
            (0, 0)
        }
    };

    // --- Step 6: Assemble the LedgerState. ---

    let source_account = muxed_account_to_account_id(&tx.source_account);
    let host_function_xdr = encode_xdr(&invoke_op.host_function, "HostFunction")?;
    let resources_xdr = encode_xdr(&soroban_data.resources, "SorobanResources")?;
    let source_account_xdr = encode_xdr(&source_account, "AccountId")?;
    let auth_entries_xdr = invoke_op
        .auth
        .iter()
        .map(|a| encode_xdr(a, "SorobanAuthorizationEntry"))
        .collect::<GratResult<Vec<_>>>()?;

    let network_id: [u8; 32] = Sha256::digest(network.network_passphrase.as_bytes()).into();

    Ok(LedgerState {
        ledger_sequence,
        entries,
        reconstruction_path: ReconstructionPath::ColdPath,
        invocation: InvocationInput {
            host_function_xdr,
            resources_xdr,
            source_account_xdr,
            auth_entries_xdr,
            read_only_keys,
            read_write_keys,
            ttl_by_key,
            cpu_cost_params,
            mem_cost_params,
            network_id,
            protocol_version,
            timestamp,
            base_reserve: BASE_RESERVE_STROOPS,
            min_temp_entry_ttl: archival_settings.min_temporary_ttl,
            min_persistent_entry_ttl: archival_settings.min_persistent_ttl,
            max_entry_ttl: archival_settings.max_entry_ttl,
            cpu_instructions_limit: u64::from(soroban_data.resources.instructions),
        },
    })
}

// ---------------------------------------------------------------------------
// Config extraction helpers (cold path)
// ---------------------------------------------------------------------------

fn extract_cpu_cost_params(
    entries: &HashMap<String, Vec<u8>>,
    key_b64: &str,
) -> GratResult<ContractCostParams> {
    let bytes = entries.get(key_b64).ok_or_else(|| {
        GratError::ReplayError(
            "CPU cost parameters not found in archive buckets — cannot build an execution budget"
                .to_string(),
        )
    })?;
    let ledger_entry = LedgerEntry::from_xdr(bytes, Limits::none()).map_err(|e| {
        GratError::XdrDecodingFailed {
            type_name: "LedgerEntry",
            reason: e.to_string(),
        }
    })?;
    if let LedgerEntryData::ConfigSetting(
        ConfigSettingEntry::ContractCostParamsCpuInstructions(p),
    ) = ledger_entry.data
    {
        Ok(p)
    } else {
        Err(GratError::ReplayError(
            "LedgerEntry for CPU cost key is not ContractCostParamsCpuInstructions".to_string(),
        ))
    }
}

fn extract_mem_cost_params(
    entries: &HashMap<String, Vec<u8>>,
    key_b64: &str,
) -> GratResult<ContractCostParams> {
    let bytes = entries.get(key_b64).ok_or_else(|| {
        GratError::ReplayError(
            "Memory cost parameters not found in archive buckets — cannot build an execution \
             budget"
                .to_string(),
        )
    })?;
    let ledger_entry = LedgerEntry::from_xdr(bytes, Limits::none()).map_err(|e| {
        GratError::XdrDecodingFailed {
            type_name: "LedgerEntry",
            reason: e.to_string(),
        }
    })?;
    if let LedgerEntryData::ConfigSetting(ConfigSettingEntry::ContractCostParamsMemoryBytes(p)) =
        ledger_entry.data
    {
        Ok(p)
    } else {
        Err(GratError::ReplayError(
            "LedgerEntry for mem cost key is not ContractCostParamsMemoryBytes".to_string(),
        ))
    }
}

fn extract_archival_settings(
    entries: &HashMap<String, Vec<u8>>,
    key_b64: &str,
) -> GratResult<StateArchivalSettings> {
    let bytes = entries.get(key_b64).ok_or_else(|| {
        GratError::ReplayError(
            "State-archival settings not found in archive buckets — cannot determine entry TTLs"
                .to_string(),
        )
    })?;
    let ledger_entry = LedgerEntry::from_xdr(bytes, Limits::none()).map_err(|e| {
        GratError::XdrDecodingFailed {
            type_name: "LedgerEntry",
            reason: e.to_string(),
        }
    })?;
    if let LedgerEntryData::ConfigSetting(ConfigSettingEntry::StateArchival(s)) =
        ledger_entry.data
    {
        Ok(s)
    } else {
        Err(GratError::ReplayError(
            "LedgerEntry for archival key is not StateArchival".to_string(),
        ))
    }
}

// ---------------------------------------------------------------------------
// Shared helpers (used by both hot and cold paths)
// ---------------------------------------------------------------------------

fn extract_transaction(envelope: &TransactionEnvelope) -> GratResult<&Transaction> {
    match envelope {
        TransactionEnvelope::Tx(TransactionV1Envelope { tx, .. }) => Ok(tx),
        TransactionEnvelope::TxFeeBump(fb) => match &fb.tx.inner_tx {
            FeeBumpTransactionInnerTx::Tx(TransactionV1Envelope { tx, .. }) => Ok(tx),
        },
        TransactionEnvelope::TxV0(_) => Err(GratError::ReplayError(
            "Transaction envelope is a pre-Soroban V0 envelope and cannot invoke a host function"
                .to_string(),
        )),
    }
}

fn extract_invoke_host_function_op(tx: &Transaction) -> GratResult<&InvokeHostFunctionOp> {
    tx.operations
        .iter()
        .find_map(|op| match &op.body {
            OperationBody::InvokeHostFunction(invoke) => Some(invoke),
            _ => None,
        })
        .ok_or(GratError::NotSorobanTransaction)
}

fn muxed_account_to_account_id(account: &MuxedAccount) -> AccountId {
    let ed25519 = match account {
        MuxedAccount::Ed25519(key) => key.clone(),
        MuxedAccount::MuxedEd25519(med) => med.ed25519.clone(),
    };
    AccountId(PublicKey::PublicKeyTypeEd25519(ed25519))
}

fn config_setting_key(config_setting_id: ConfigSettingId) -> LedgerKey {
    LedgerKey::ConfigSetting(LedgerKeyConfigSetting { config_setting_id })
}

fn encode_key(key: &LedgerKey) -> GratResult<String> {
    let bytes = encode_xdr(key, "LedgerKey")?;
    Ok(STANDARD.encode(bytes))
}

fn encode_keys<'a>(keys: impl Iterator<Item = &'a LedgerKey>) -> GratResult<Vec<String>> {
    keys.map(encode_key).collect()
}

pub(crate) fn encode_xdr<T: WriteXdr>(value: &T, type_name: &'static str) -> GratResult<Vec<u8>> {
    value
        .to_xdr(Limits::none())
        .map_err(|e| GratError::XdrDecodingFailed {
            type_name,
            reason: e.to_string(),
        })
}

/// Normalize a base64-encoded `LedgerKey` XDR into a canonical, human-readable
/// string suitable for display in state diffs and for use as a stable map key.
///
/// ## Format
///
/// The canonical form is `<kind>/<discriminating-fields>`:
///
/// | LedgerKey variant   | Format                                    |
/// |---------------------|-------------------------------------------|
/// | Account             | `account/<base32-account-id>`             |
/// | TrustLine           | `trustline/<account-id>/<asset>`          |
/// | ContractData        | `contract_data/<contract-id>/<key-hex>`   |
/// | ContractCode        | `contract_code/<wasm-hash-hex>`           |
/// | ConfigSetting       | `config_setting/<id>`                     |
/// | Ttl                 | `ttl/<key-hash-hex>`                      |
/// | *(other/unknown)*   | `raw/<original-base64>`                   |
///
/// If the input is not valid base64 or cannot be decoded as a `LedgerKey` XDR,
/// the function returns `raw/<input>` rather than panicking, so callers always
/// receive a non-empty, printable string.
///
/// The same logical key — identical XDR bytes — always produces the same
/// normalized string, making it safe to use as a diff map key across runs.
pub fn normalize_ledger_key(key_b64: &str) -> String {
    use stellar_xdr::curr::{LedgerKey, LedgerKeyContractData, ReadXdr};

    // 1. Decode base64
    let bytes = match STANDARD.decode(key_b64) {
        Ok(b) => b,
        Err(_) => return format!("raw/{key_b64}"),
    };

    // 2. Decode XDR
    let ledger_key = match LedgerKey::from_xdr(&bytes, Limits::none()) {
        Ok(k) => k,
        Err(_) => return format!("raw/{key_b64}"),
    };

    // 3. Render a canonical string
    match &ledger_key {
        LedgerKey::Account(acc) => {
            let account_id = stellar_strkey::Strkey::PublicKeyEd25519(
                stellar_strkey::ed25519::PublicKey(match &acc.account_id.0 {
                    PublicKey::PublicKeyTypeEd25519(k) => k.0,
                }),
            )
            .to_string();
            format!("account/{account_id}")
        }
        LedgerKey::Trustline(tl) => {
            let account_id = stellar_strkey::Strkey::PublicKeyEd25519(
                stellar_strkey::ed25519::PublicKey(match &tl.account_id.0 {
                    PublicKey::PublicKeyTypeEd25519(k) => k.0,
                }),
            )
            .to_string();
            let asset = match &tl.asset {
                stellar_xdr::curr::TrustLineAsset::Native => "XLM".to_string(),
                stellar_xdr::curr::TrustLineAsset::CreditAlphanum4(a) => {
                    String::from_utf8_lossy(&a.asset_code.0)
                        .trim_end_matches('\0')
                        .to_string()
                }
                stellar_xdr::curr::TrustLineAsset::CreditAlphanum12(a) => {
                    String::from_utf8_lossy(&a.asset_code.0)
                        .trim_end_matches('\0')
                        .to_string()
                }
                stellar_xdr::curr::TrustLineAsset::PoolShare(p) => {
                    format!("pool:{}", hex::encode(p.0))
                }
            };
            format!("trustline/{account_id}/{asset}")
        }
        LedgerKey::ContractData(LedgerKeyContractData { contract, key, .. }) => {
            let contract_str = match contract {
                stellar_xdr::curr::ScAddress::Account(acc) => {
                    stellar_strkey::Strkey::PublicKeyEd25519(stellar_strkey::ed25519::PublicKey(
                        match &acc.0 {
                            PublicKey::PublicKeyTypeEd25519(k) => k.0,
                        },
                    ))
                    .to_string()
                }
                stellar_xdr::curr::ScAddress::Contract(hash) => {
                    stellar_strkey::Strkey::Contract(stellar_strkey::Contract(hash.0))
                        .to_string()
                }
            };
            let key_xdr = key
                .to_xdr(Limits::none())
                .map(|b| hex::encode(&b))
                .unwrap_or_else(|_| "?".to_string());
            format!("contract_data/{contract_str}/{key_xdr}")
        }
        LedgerKey::ContractCode(cc) => {
            format!("contract_code/{}", hex::encode(cc.hash.0))
        }
        LedgerKey::ConfigSetting(cs) => {
            format!("config_setting/{}", cs.config_setting_id as u32)
        }
        LedgerKey::Ttl(ttl) => {
            format!("ttl/{}", hex::encode(ttl.key_hash.0))
        }
        _ => format!("raw/{key_b64}"),
    }
}
