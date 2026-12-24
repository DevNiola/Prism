//! Structural diffs for Soroban contract storage entries.

use crate::types::trace::{DiffChangeType, LedgerEntryDiff, StateDiff};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use std::fmt::{self, Debug};
use stellar_xdr::curr::{
    AccountEntry, AccountId, Asset, ContractCodeEntry, ContractDataEntry, Hash, LedgerEntry,
    LedgerEntryChange, LedgerEntryData, LedgerKey, PublicKey, ScAddress, ScMap, ScVal, Signer,
    TrustLineEntry, Uint256,
};
use stellar_strkey::Contract as StrkeyContract;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccountEntryDiff {
    pub balance_change: i64,
    pub seq_num_change: i64,
    pub num_sub_entries_change: i32,
    pub added_signers: Vec<Signer>,
    pub removed_signers: Vec<Signer>,
}

impl fmt::Display for AccountEntryDiff {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        writeln!(f, "AccountEntry Diff:")?;

        if self.balance_change != 0 {
            let direction = if self.balance_change > 0 { "+" } else { "" };
            writeln!(
                f,
                "  💰 Balance: {}{} XLM (stroops)",
                direction, self.balance_change
            )?;
        }

        if self.seq_num_change != 0 {
            let direction = if self.seq_num_change > 0 { "+" } else { "" };
            writeln!(f, "  🔢 Sequence: {}{}", direction, self.seq_num_change)?;
        }

        if self.num_sub_entries_change != 0 {
            let direction = if self.num_sub_entries_change > 0 {
                "+"
            } else {
                ""
            };
            writeln!(
                f,
                "  📦 Sub-entries: {}{}",
                direction, self.num_sub_entries_change
            )?;
        }

        if !self.added_signers.is_empty() {
            writeln!(f, "  🔐 Added Signers: {}", self.added_signers.len())?;
            for signer in &self.added_signers {
                writeln!(f, "    - {signer:?}")?;
            }
        }

        if !self.removed_signers.is_empty() {
            writeln!(f, "  🔓 Removed Signers: {}", self.removed_signers.len())?;
            for signer in &self.removed_signers {
                writeln!(f, "    - {signer:?}")?;
            }
        }

        Ok(())
    }
}

pub fn diff_account_entry(old: &AccountEntry, new: &AccountEntry) -> AccountEntryDiff {
    let balance_change = new.balance - old.balance;
    let seq_num_change = new.seq_num.0 - old.seq_num.0;

    let old_sub = old.num_sub_entries.cast_signed();
    let new_sub = new.num_sub_entries.cast_signed();
    let num_sub_entries_change = new_sub - old_sub;

    let mut added_signers = Vec::new();
    let mut removed_signers = Vec::new();

    let old_signers = old.signers.as_vec();
    let new_signers = new.signers.as_vec();

    for signer in new_signers {
        if !old_signers.contains(signer) {
            added_signers.push(signer.clone());
        }
    }

    for signer in old_signers {
        if !new_signers.contains(signer) {
            removed_signers.push(signer.clone());
        }
    }

    AccountEntryDiff {
        balance_change,
        seq_num_change,
        num_sub_entries_change,
        added_signers,
        removed_signers,
    }
}



/// Report a contract WASM code hash rotation.
///
/// The code hash uniquely identifies the deployed bytecode, so a changed hash
/// is reported as an update with the previous and replacement hashes in hex.
/// No entry is returned when the hashes are equal.
pub fn diff_contract_code_entry(old: &ContractCodeEntry, new: &ContractCodeEntry) -> StateDiff {
    let old_hash = hex::encode(old.hash.0);
    let new_hash = hex::encode(new.hash.0);

    let entries = if old.hash == new.hash {
        Vec::new()
    } else {
        vec![LedgerEntryDiff {
            key: "contract_code.hash".to_owned(),
            before: Some(old_hash),
            after: Some(new_hash),
            change_type: DiffChangeType::Updated,
        }]
    };

    StateDiff { entries }
}

/// Compute the changes to a contract storage entry's value.
///
/// Maps are compared by their XDR keys, vectors by index, and scalar values
/// directly. Each changed path is reported as a separate state-diff entry.
/// Unchanged values are omitted.
pub fn diff_contract_data(old: &ContractDataEntry, new: &ContractDataEntry) -> StateDiff {
    let mut entries = Vec::new();
    let root = format!("storage[{}]", json_string(&old.key));
    diff_value(&old.val, &new.val, &root, &mut entries);
    StateDiff { entries }
}

/// Compute the changes to a trustline entry.
///
/// Reports balance shifts, limit changes, authorization flag changes, and
/// liability changes for classic assets. The asset field is rendered in a
/// human-readable form (e.g. "USDC:ISSUER" or "native").
pub fn diff_trustline_entry(old: &TrustLineEntry, new: &TrustLineEntry) -> StateDiff {
    let mut entries = Vec::new();
    let asset = format_asset(&old.asset);
    let root = format!("trustline[{asset}]");

    if old.balance != new.balance {
        entries.push(LedgerEntryDiff {
            key: format!("{root}.balance"),
            before: Some(old.balance.to_string()),
            after: Some(new.balance.to_string()),
            change_type: DiffChangeType::Updated,
        });
    }

    if old.limit != new.limit {
        entries.push(LedgerEntryDiff {
            key: format!("{root}.limit"),
            before: Some(old.limit.to_string()),
            after: Some(new.limit.to_string()),
            change_type: DiffChangeType::Updated,
        });
    }

    if old.flags != new.flags {
        entries.push(LedgerEntryDiff {
            key: format!("{root}.flags"),
            before: Some(format!("{:?}", old.flags)),
            after: Some(format!("{:?}", new.flags)),
            change_type: DiffChangeType::Updated,
        });
    }

    if old.ext != new.ext {
        entries.push(LedgerEntryDiff {
            key: format!("{root}.ext"),
            before: Some(format!("{:?}", old.ext)),
            after: Some(format!("{:?}", new.ext)),
            change_type: DiffChangeType::Updated,
        });
    }

    StateDiff { entries }
}

fn format_asset(asset: &stellar_xdr::curr::TrustLineAsset) -> String {
    match asset {
        stellar_xdr::curr::TrustLineAsset::Native => "native".to_owned(),
        stellar_xdr::curr::TrustLineAsset::CreditAlphanum4(a) => {
            let code = String::from_utf8_lossy(&a.asset_code.0)
                .trim_end_matches('\0')
                .to_owned();
            format!("{code}:{}", a.issuer.to_string())
        }
        stellar_xdr::curr::TrustLineAsset::CreditAlphanum12(a) => {
            let code = String::from_utf8_lossy(&a.asset_code.0)
                .trim_end_matches('\0')
                .to_owned();
            format!("{code}:{}", a.issuer.to_string())
        }
        stellar_xdr::curr::TrustLineAsset::PoolShare(pool) => format!("pool_share:{}", hex::encode(&pool.0)),
    }
}

// ---------------------------------------------------------------------------
// Per-operation read/write sets, consumed by the cross-operation analyzer
// ---------------------------------------------------------------------------

/// Read/write footprint and modification summary of a single operation,
/// derived from the ledger-entry changes that the operation's transaction
/// meta records for it.
///
/// Keys are stable strings identifying a storage key or ledger entry (for
/// example `contract_data/<strkey>/persistent[{"symbol":"state"}]`), so the
/// footprints of two different operations can be intersected to find shared
/// state.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct OperationStateAccess {
    /// Storage keys / ledger entries the operation read (pre-state snapshots).
    pub reads: BTreeSet<String>,

    /// Storage keys / ledger entries the operation created, updated or removed.
    pub writes: BTreeSet<String>,

    /// Per written key, the before/after values the operation produced.
    pub modifications: BTreeMap<String, StorageModification>,
}

/// A single state modification performed by an operation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StorageModification {
    pub change_type: DiffChangeType,

    pub before: Option<String>,

    pub after: Option<String>,
}

impl StorageModification {
    /// Human-readable rendering used in causal-chain descriptions.
    pub fn summary(&self) -> String {
        match (self.before.as_deref(), self.after.as_deref()) {
            (Some(before), Some(after)) => format!("value {before} -> {after}"),
            (None, Some(after)) => format!("created value {after}"),
            (Some(before), None) => format!("removed value {before}"),
            (None, None) => "modified the entry".to_owned(),
        }
    }
}

impl OperationStateAccess {
    /// Derive the footprint of one operation from its ledger-entry changes.
    ///
    /// A `State` change records a read of the pre-state entry; `Created`,
    /// `Updated` and `Removed` changes record writes. Updates are paired with
    /// their preceding `State` snapshot so the modification carries both the
    /// before and the after value.
    pub fn from_changes(changes: &[LedgerEntryChange]) -> Self {
        let mut access = Self::default();
        let mut pre_state: BTreeMap<String, LedgerEntry> = BTreeMap::new();

        for change in changes {
            match change {
                LedgerEntryChange::State(entry) => {
                    let Some(key) = ledger_entry_storage_key(entry) else {
                        continue;
                    };
                    access.reads.insert(key.clone());
                    pre_state.insert(key.clone(), entry.clone());
                    if let Some(value) = ledger_entry_value(entry) {
                        access
                            .modifications
                            .entry(key)
                            .or_insert_with(|| StorageModification {
                                change_type: DiffChangeType::Unchanged,
                                before: Some(value.clone()),
                                after: Some(value),
                            });
                    }
                }
                LedgerEntryChange::Updated(entry) => {
                    let Some(key) = ledger_entry_storage_key(entry) else {
                        continue;
                    };
                    access.writes.insert(key.clone());
                    let modification = match pre_state.get(&key) {
                        Some(before_entry) => StorageModification {
                            change_type: DiffChangeType::Updated,
                            before: updated_entry_summary(before_entry, entry)
                                .or_else(|| ledger_entry_value(before_entry)),
                            after: ledger_entry_value(entry),
                        },
                        None => StorageModification {
                            change_type: DiffChangeType::Updated,
                            before: None,
                            after: ledger_entry_value(entry),
                        },
                    };
                    access.modifications.insert(key, modification);
                }
                LedgerEntryChange::Created(entry) => {
                    let Some(key) = ledger_entry_storage_key(entry) else {
                        continue;
                    };
                    access.writes.insert(key.clone());
                    access.modifications.insert(
                        key,
                        StorageModification {
                            change_type: DiffChangeType::Created,
                            before: None,
                            after: ledger_entry_value(entry),
                        },
                    );
                }
                LedgerEntryChange::Removed(removed_key) => {
                    let key = ledger_key_storage_key(removed_key)
                        .unwrap_or_else(|| fallback_key(removed_key));
                    access.writes.insert(key.clone());
                    access.modifications.insert(
                        key,
                        StorageModification {
                            change_type: DiffChangeType::Deleted,
                            before: pre_state.get(&key).and_then(ledger_entry_value),
                            after: None,
                        },
                    );
                }
            }
        }

        access
    }
}

/// Stable identifier for the storage key or ledger entry an entry occupies.
pub fn ledger_entry_storage_key(entry: &LedgerEntry) -> Option<String> {
    match &entry.data {
        LedgerEntryData::ContractData(data) => Some(format!(
            "contract_data/{}/{}[{}]",
            contract_address_string(&data.contract),
            durability_segment(&data.durability),
            json_string(&data.key),
        )),
        LedgerEntryData::ContractCode(code) => {
            Some(format!("contract_code/{}", hex::encode(code.hash.0)))
        }
        LedgerEntryData::Account(account) => Some(format!(
            "account/{}",
            account_address_string(&account.account_id)
        )),
        LedgerEntryData::Trustline(trust) => Some(format!(
            "trustline/{}/{}",
            account_address_string(&trust.account_id),
            format_asset(&trust.asset)
        )),
        _ => None,
    }
}

/// Stable identifier for the storage key or ledger entry a removed key names.
pub fn ledger_key_storage_key(key: &LedgerKey) -> Option<String> {
    match key {
        LedgerKey::ContractData(data) => Some(format!(
            "contract_data/{}/{}[{}]",
            contract_address_string(&data.contract),
            durability_segment(&data.durability),
            json_string(&data.key),
        )),
        LedgerKey::ContractCode(code) => {
            Some(format!("contract_code/{}", hex::encode(code.hash.0)))
        }
        LedgerKey::Account(account) => Some(format!("account/{}", account_address_string(account))),
        _ => None,
    }
}

fn durability_segment<D: Debug>(durability: &D) -> String {
    format!("{durability:?}").to_ascii_lowercase()
}

fn contract_address_string(address: &ScAddress) -> String {
    match address {
        ScAddress::Contract(Hash(bytes)) => StrkeyContract(*bytes).to_string(),
        ScAddress::Account(account) => account_address_string(account),
    }
}

fn account_address_string(account: &AccountId) -> String {
    match &account.0 {
        PublicKey::PublicKeyTypeEd25519(Uint256(bytes)) => {
            stellar_strkey::ed25519::PublicKey(*bytes).to_string()
        }
    }
}

fn fallback_key<T: Debug + Serialize>(value: &T) -> String {
    json_string(value)
}

fn ledger_entry_value(entry: &LedgerEntry) -> Option<String> {
    match &entry.data {
        LedgerEntryData::ContractData(data) => Some(json_string(&data.val)),
        LedgerEntryData::ContractCode(code) => Some(hex::encode(code.hash.0)),
        LedgerEntryData::Trustline(trust) => Some(json_string(&trust.balance)),
        LedgerEntryData::Account(account) => Some(json_string(&account.balance)),
        _ => None,
    }
}

fn updated_entry_summary(old: &LedgerEntry, new: &LedgerEntry) -> Option<String> {
    let diff = diff_ledger_entries(old, new)?;
    Some(
        diff.entries
            .iter()
            .map(|entry| {
                format!(
                    "{}: {} -> {}",
                    entry.key,
                    entry.before.as_deref().unwrap_or("absent"),
                    entry.after.as_deref().unwrap_or("absent")
                )
            })
            .collect::<Vec<_>>()
            .join("; "),
    )
}

fn diff_ledger_entries(old: &LedgerEntry, new: &LedgerEntry) -> Option<StateDiff> {
    match (&old.data, &new.data) {
        (LedgerEntryData::ContractData(a), LedgerEntryData::ContractData(b)) => {
            Some(diff_contract_data(a, b))
        }
        (LedgerEntryData::ContractCode(a), LedgerEntryData::ContractCode(b)) => {
            Some(diff_contract_code_entry(a, b))
        }
        (LedgerEntryData::Trustline(a), LedgerEntryData::Trustline(b)) => {
            Some(diff_trustline_entry(a, b))
        }
        (LedgerEntryData::Account(a), LedgerEntryData::Account(b)) => {
            Some(account_diff_state(a, b))
        }
        _ => None,
    }
}

fn account_diff_state(old: &AccountEntry, new: &AccountEntry) -> StateDiff {
    let diff = diff_account_entry(old, new);
    let mut entries = Vec::new();

    if diff.balance_change != 0 {
        entries.push(change_summary_entry("account.balance", diff.balance_change));
    }
    if diff.seq_num_change != 0 {
        entries.push(change_summary_entry("account.seq_num", diff.seq_num_change));
    }
    if diff.num_sub_entries_change != 0 {
        entries.push(change_summary_entry(
            "account.num_sub_entries",
            i64::from(diff.num_sub_entries_change),
        ));
    }
    if !diff.added_signers.is_empty() || !diff.removed_signers.is_empty() {
        entries.push(LedgerEntryDiff {
            key: format!(
                "account.signers(+{}/{})",
                diff.added_signers.len(),
                diff.removed_signers.len()
            ),
            before: None,
            after: None,
            change_type: DiffChangeType::Updated,
        });
    }

    StateDiff { entries }
}

fn change_summary_entry(key: &str, change: i64) -> LedgerEntryDiff {
    LedgerEntryDiff {
        key: format!("{key}({change:+})"),
        before: None,
        after: None,
        change_type: DiffChangeType::Updated,
    }
}

fn diff_value(old: &ScVal, new: &ScVal, path: &str, entries: &mut Vec<LedgerEntryDiff>) {
    match (old, new) {
        (ScVal::Map(Some(old_map)), ScVal::Map(Some(new_map))) => {
            diff_map(old_map, new_map, path, entries);
        }
        (ScVal::Vec(Some(old_vec)), ScVal::Vec(Some(new_vec))) => {
            let shared_len = old_vec.len().min(new_vec.len());
            for (index, (old_value, new_value)) in old_vec
                .iter()
                .zip(new_vec.iter())
                .take(shared_len)
                .enumerate()
            {
                diff_value(old_value, new_value, &format!("{path}[{index}]"), entries);
            }

            for (index, value) in old_vec.iter().enumerate().skip(shared_len) {
                push_change(
                    entries,
                    format!("{path}[{index}]"),
                    Some(value),
                    None,
                    DiffChangeType::Deleted,
                );
            }
            for (index, value) in new_vec.iter().enumerate().skip(shared_len) {
                push_change(
                    entries,
                    format!("{path}[{index}]"),
                    None,
                    Some(value),
                    DiffChangeType::Created,
                );
            }
        }
        _ if old != new => push_change(
            entries,
            path.to_owned(),
            Some(old),
            Some(new),
            DiffChangeType::Updated,
        ),
        _ => {}
    }
}

fn diff_map(old: &ScMap, new: &ScMap, path: &str, entries: &mut Vec<LedgerEntryDiff>) {
    let mut matched_new = vec![false; new.len()];

    for old_entry in old.iter() {
        if let Some((index, new_entry)) = new
            .iter()
            .enumerate()
            .find(|(_, candidate)| candidate.key == old_entry.key)
        {
            matched_new[index] = true;
            diff_value(
                &old_entry.val,
                &new_entry.val,
                &format!("{path}[{}]", json_string(&old_entry.key)),
                entries,
            );
        } else {
            push_change(
                entries,
                format!("{path}[{}]", json_string(&old_entry.key)),
                Some(&old_entry.val),
                None,
                DiffChangeType::Deleted,
            );
        }
    }

    for (index, new_entry) in new.iter().enumerate() {
        if !matched_new[index] {
            push_change(
                entries,
                format!("{path}[{}]", json_string(&new_entry.key)),
                None,
                Some(&new_entry.val),
                DiffChangeType::Created,
            );
        }
    }
}

fn push_change(
    entries: &mut Vec<LedgerEntryDiff>,
    key: String,
    before: Option<&ScVal>,
    after: Option<&ScVal>,
    change_type: DiffChangeType,
) {
    entries.push(LedgerEntryDiff {
        key,
        before: before.map(json_string),
        after: after.map(json_string),
        change_type,
    });
}

fn json_string<T: Debug + Serialize>(value: &T) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| format!("{value:?}"))
}

#[cfg(test)]
mod tests {
use super::*;
    use stellar_xdr::curr::{
        AccountEntryExt, AccountId, PublicKey, SequenceNumber, SignerKey, String32, StringM, Thresholds,
        Uint256, VecM,
    };

    fn dummy_account_entry() -> AccountEntry {
        AccountEntry {
            account_id: AccountId(PublicKey::PublicKeyTypeEd25519(Uint256([0; 32]))),
            balance: 1000,
            seq_num: SequenceNumber(10),
            num_sub_entries: 2,
            inflation_dest: None,
            flags: 0,
            home_domain: String32(StringM::default()),
            thresholds: Thresholds([0; 4]),
            signers: VecM::default(),
            ext: AccountEntryExt::V0,
        }
    }

    #[test]
    fn test_diff_balance_and_seq() {
        let old = dummy_account_entry();
        let mut new = old.clone();
        new.balance = 800; // 200 fee deduction
        new.seq_num = SequenceNumber(11); // +1 seq

        let diff = diff_account_entry(&old, &new);
        assert_eq!(diff.balance_change, -200);
        assert_eq!(diff.seq_num_change, 1);
        assert_eq!(diff.num_sub_entries_change, 0);
        assert!(diff.added_signers.is_empty());
        assert!(diff.removed_signers.is_empty());
    }

    #[test]
    fn test_diff_signers() {
        let mut old = dummy_account_entry();
        let mut new = dummy_account_entry();

        let signer1 = Signer {
            key: SignerKey::Ed25519(Uint256([1; 32])),
            weight: 1,
        };
        let signer2 = Signer {
            key: SignerKey::Ed25519(Uint256([2; 32])),
            weight: 2,
        };

        let mut old_signers = old.signers.to_vec();
        old_signers.push(signer1.clone());
        old.signers = old_signers.try_into().unwrap();

        let mut new_signers = new.signers.to_vec();
        new_signers.push(signer2.clone());
        new.signers = new_signers.try_into().unwrap();

        let diff = diff_account_entry(&old, &new);
        assert_eq!(diff.added_signers.len(), 1);
        assert_eq!(diff.added_signers[0], signer2);

        assert_eq!(diff.removed_signers.len(), 1);
        assert_eq!(diff.removed_signers[0], signer1);
    }

use super::{diff_contract_code_entry, diff_contract_data, diff_trustline_entry};
    use crate::types::trace::DiffChangeType;
    use stellar_xdr::curr::{
        AccountId, Asset, AssetCode12, AssetCode4, ContractCodeEntry, ContractCodeEntryExt,
        ContractDataDurability, ContractDataEntry, ExtensionPoint, Hash, PublicKey, ScMapEntry,
        ScSymbol, ScVal, StringM, TrustLineEntry, TrustLineEntryExt, TrustLineFlags, Uint256,
    };

    fn contract_code(hash: [u8; 32]) -> ContractCodeEntry {
        ContractCodeEntry {
            ext: ContractCodeEntryExt::V0,
            hash: Hash(hash),
            code: Default::default(),
        }
    }

    fn contract_data(val: ScVal) -> ContractDataEntry {
        ContractDataEntry {
            ext: ExtensionPoint::V0,
            contract: stellar_xdr::curr::ScAddress::Contract(Hash([0; 32])),
            key: ScVal::Symbol(ScSymbol(StringM::try_from("state").expect("symbol"))),
            durability: ContractDataDurability::Persistent,
            val,
        }
    }

    fn symbol(value: &str) -> ScVal {
        ScVal::Symbol(ScSymbol(StringM::try_from(value).expect("symbol")))
    }

    #[test]
    fn deeply_reports_added_deleted_and_modified_map_values() {
        let old = contract_data(ScVal::Map(Some(
            vec![ScMapEntry {
                key: symbol("account"),
                val: ScVal::Map(Some(
                    vec![
                        ScMapEntry {
                            key: symbol("balance"),
                            val: ScVal::I64(10),
                        },
                        ScMapEntry {
                            key: symbol("obsolete"),
                            val: ScVal::Bool(true),
                        },
                    ]
                    .try_into()
                    .expect("nested map"),
                )),
            }]
            .try_into()
            .expect("map"),
        )));
        let new = contract_data(ScVal::Map(Some(
            vec![ScMapEntry {
                key: symbol("account"),
                val: ScVal::Map(Some(
                    vec![
                        ScMapEntry {
                            key: symbol("balance"),
                            val: ScVal::I64(25),
                        },
                        ScMapEntry {
                            key: symbol("active"),
                            val: ScVal::Bool(true),
                        },
                    ]
                    .try_into()
                    .expect("nested map"),
                )),
            }]
            .try_into()
            .expect("map"),
        )));

        let diff = diff_contract_data(&old, &new);

        assert_eq!(diff.entries.len(), 3);
        assert!(matches!(
            diff.entries[0].change_type,
            DiffChangeType::Updated
        ));
        assert_eq!(diff.entries[0].before.as_deref(), Some(r#"{"i64":10}"#));
        assert_eq!(diff.entries[0].after.as_deref(), Some(r#"{"i64":25}"#));
        assert!(matches!(
            diff.entries[1].change_type,
            DiffChangeType::Deleted
        ));
        assert!(matches!(
            diff.entries[2].change_type,
            DiffChangeType::Created
        ));
        assert!(diff.entries[0].key.contains("balance"));
        assert!(diff.entries[1].key.contains("obsolete"));
        assert!(diff.entries[2].key.contains("active"));
    }

    #[test]
    fn equal_values_produce_no_changes() {
        let entry = contract_data(ScVal::Vec(Some(
            vec![ScVal::U32(7)].try_into().expect("vector"),
        )));

        assert!(diff_contract_data(&entry, &entry).entries.is_empty());
    }

    #[test]
    fn vector_length_changes_are_reported_by_index() {
        let old = contract_data(ScVal::Vec(Some(
            vec![ScVal::U32(1), ScVal::U32(2)]
                .try_into()
                .expect("vector"),
        )));
        let new = contract_data(ScVal::Vec(Some(
            vec![ScVal::U32(1), ScVal::U32(2), ScVal::U32(3)]
                .try_into()
                .expect("vector"),
        )));

        let diff = diff_contract_data(&old, &new);

        assert_eq!(diff.entries.len(), 1);
        assert!(matches!(
            diff.entries[0].change_type,
            DiffChangeType::Created
        ));
        assert!(diff.entries[0].key.ends_with("[2]"));
    }

    #[test]
    fn contract_code_hash_rotation_reports_before_and_after_hashes() {
        let old = contract_code([0x11; 32]);
        let new = contract_code([0x22; 32]);

        let diff = diff_contract_code_entry(&old, &new);
        let expected_old_hash = "11".repeat(32);
        let expected_new_hash = "22".repeat(32);

        assert_eq!(diff.entries.len(), 1);
        assert_eq!(diff.entries[0].key, "contract_code.hash");
        assert_eq!(
            diff.entries[0].before.as_deref(),
            Some(expected_old_hash.as_str())
        );
        assert_eq!(
            diff.entries[0].after.as_deref(),
            Some(expected_new_hash.as_str())
        );
        assert!(matches!(
            diff.entries[0].change_type,
            DiffChangeType::Updated
        ));
    }

    #[test]
    fn identical_contract_code_hashes_produce_no_changes() {
        let entry = contract_code([0x11; 32]);

        assert!(diff_contract_code_entry(&entry, &entry).entries.is_empty());
    }

    fn trustline(
        asset: stellar_xdr::curr::TrustLineAsset,
        balance: i64,
        limit: i64,
        flags: u32,
    ) -> TrustLineEntry {
        TrustLineEntry {
            account_id: AccountId(PublicKey::PublicKeyTypeEd25519(Uint256([0; 32]))),
            asset,
            balance,
            limit,
            flags: TrustLineFlags::from_bits_truncate(flags),
            ext: TrustLineEntryExt::V0,
        }
    }

    fn usdc_asset() -> stellar_xdr::curr::TrustLineAsset {
        stellar_xdr::curr::TrustLineAsset::CreditAlphanum4(stellar_xdr::curr::AlphaNum4 { asset_code: AssetCode4(*b"USDC"), issuer: AccountId(PublicKey::PublicKeyTypeEd25519(Uint256([0; 32]))) })
    }

    #[test]
    fn trustline_balance_change_is_reported() {
        let old = trustline(usdc_asset(), 100, 1000, 0);
        let new = trustline(usdc_asset(), 250, 1000, 0);

        let diff = diff_trustline_entry(&old, &new);

        assert_eq!(diff.entries.len(), 1);
        assert!(diff.entries[0].key.contains("balance"));
        assert_eq!(diff.entries[0].before.as_deref(), Some("100"));
        assert_eq!(diff.entries[0].after.as_deref(), Some("250"));
        assert!(matches!(
            diff.entries[0].change_type,
            DiffChangeType::Updated
        ));
    }

    #[test]
    fn trustline_limit_and_flags_changes_are_reported() {
        let old = trustline(usdc_asset(), 100, 1000, 0);
        let new = trustline(usdc_asset(), 100, 5000, 1);

        let diff = diff_trustline_entry(&old, &new);

        assert_eq!(diff.entries.len(), 2);
        assert!(diff.entries.iter().any(|e| e.key.contains("limit")));
        assert!(diff.entries.iter().any(|e| e.key.contains("flags")));
    }

    #[test]
    fn trustline_asset_is_rendered_human_readably() {
        let old = trustline(usdc_asset(), 0, 1000, 0);
        let new = trustline(usdc_asset(), 1, 1000, 0);

        let diff = diff_trustline_entry(&old, &new);

        assert!(diff.entries[0].key.contains("USDC"));
    }

    #[test]
    fn trustline_alphanum12_asset_is_rendered() {
        let asset = stellar_xdr::curr::TrustLineAsset::CreditAlphanum12(stellar_xdr::curr::AlphaNum12 { asset_code: AssetCode12(*b"LONGASSET\0\0\0"), issuer: AccountId(PublicKey::PublicKeyTypeEd25519(Uint256([0; 32]))) });
        let old = trustline(asset.clone(), 0, 1000, 0);
        let new = trustline(asset, 5, 1000, 0);

        let diff = diff_trustline_entry(&old, &new);

        assert!(diff.entries[0].key.contains("LONGASSET"));
    }

    #[test]
    fn trustline_native_asset_is_rendered() {
        let old = trustline(stellar_xdr::curr::TrustLineAsset::Native, 0, 1000, 0);
        let new = trustline(stellar_xdr::curr::TrustLineAsset::Native, 10, 1000, 0);

        let diff = diff_trustline_entry(&old, &new);

        assert!(diff.entries[0].key.contains("native"));
    }

    #[test]
    fn identical_trustlines_produce_no_changes() {
        let entry = trustline(usdc_asset(), 100, 1000, 0);

        assert!(diff_trustline_entry(&entry, &entry).entries.is_empty());
    }

    // -------------------------------------------------------------------
    // Per-operation read/write footprints
    // -------------------------------------------------------------------

    fn ledger_entry_from(entry: &ContractDataEntry) -> stellar_xdr::curr::LedgerEntry {
        stellar_xdr::curr::LedgerEntry {
            last_modified_ledger_seq: stellar_xdr::curr::Uint32(1),
            data: stellar_xdr::curr::LedgerEntryData::ContractData(entry.clone()),
            ext: stellar_xdr::curr::LedgerEntryExt::V0,
        }
    }

    #[test]
    fn operation_access_records_reads_writes_and_modifications() {
        let old = contract_data(ScVal::U32(1));
        let mut new = old.clone();
        new.val = ScVal::U32(2);

        let changes = vec![
            stellar_xdr::curr::LedgerEntryChange::State(ledger_entry_from(&old)),
            stellar_xdr::curr::LedgerEntryChange::Updated(ledger_entry_from(&new)),
        ];

        let access = OperationStateAccess::from_changes(&changes);

        assert_eq!(access.reads.len(), 1);
        assert_eq!(access.writes.len(), 1);
        let key = access
            .writes
            .iter()
            .next()
            .cloned()
            .expect("write key");
        assert!(access.reads.contains(&key), "shared key: {key}");
        assert!(key.starts_with("contract_data/"), "key: {key}");
        assert!(key.contains("state"), "key: {key}");

        let modification = access.modifications.get(&key).expect("modification");
        assert_eq!(modification.before.as_deref(), Some(r#"{"u32":1}"#));
        assert_eq!(modification.after.as_deref(), Some(r#"{"u32":2}"#));
        assert!(matches!(
            modification.change_type,
            DiffChangeType::Updated
        ));
    }

    #[test]
    fn created_and_removed_changes_collapse_into_a_single_write_key() {
        let entry = contract_data(ScVal::U32(7));
        let removed_key = stellar_xdr::curr::LedgerKey::ContractData(
            stellar_xdr::curr::LedgerKeyContractData {
                contract: stellar_xdr::curr::ScAddress::Contract(Hash([0; 32])),
                key: symbol("state"),
                durability: ContractDataDurability::Persistent,
            },
        );

        let changes = vec![
            stellar_xdr::curr::LedgerEntryChange::Created(ledger_entry_from(&entry)),
            stellar_xdr::curr::LedgerEntryChange::Removed(removed_key),
        ];

        let access = OperationStateAccess::from_changes(&changes);

        assert_eq!(access.writes.len(), 1);
        assert_eq!(access.modifications.len(), 1);
        let modification = access
            .modifications
            .values()
            .next()
            .cloned()
            .expect("modification");
        assert!(matches!(modification.change_type, DiffChangeType::Deleted));
        assert!(access.reads.is_empty());
    }

    #[test]
    fn distinct_contracts_and_keys_produce_distinct_footprint_keys() {
        let entry = contract_data(ScVal::U32(7));

        let mut other = entry.clone();
        other.contract =
            stellar_xdr::curr::ScAddress::Contract(Hash([9; 32]));
        other.key = symbol("other");

        let access = OperationStateAccess::from_changes(&[
            stellar_xdr::curr::LedgerEntryChange::Created(ledger_entry_from(&entry)),
            stellar_xdr::curr::LedgerEntryChange::Created(ledger_entry_from(&other)),
        ]);

        assert_eq!(access.writes.len(), 2);
    }
}
