use crate::error::{GratError, GratResult};
use crate::rpc::jsonrpc::{GetHealthParams, JsonRpcRequest, JsonRpcTransport};
use serde::{Deserialize, Serialize};
use std::fmt;
use std::str::FromStr;

/// Fee parameters that vary by network.
///
/// These govern how much the reconciler tolerates between the sum of computed
/// fee components and the actual fee charged by the network, and what the
/// minimum base fee per operation is on that network.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NetworkFeeParams {
    /// Minimum base fee per operation in stroops (Stellar minimum is 100).
    pub base_fee_per_op: i64,
    /// Fixed inclusion surcharge in stroops added on top of the base fee
    /// (e.g. for fee-bump transactions or network-specific surcharges).
    pub inclusion_surcharge: i64,
    /// Maximum absolute difference in stroops between recomputed and actual fee
    /// before a discrepancy warning is emitted.  Defaults to 1 stroop.
    pub reconciliation_tolerance_stroops: i64,
}

impl NetworkFeeParams {
    /// Parameters for Stellar Mainnet.
    pub fn mainnet() -> Self {
        Self {
            base_fee_per_op: 100,
            inclusion_surcharge: 0,
            reconciliation_tolerance_stroops: 1,
        }
    }

    /// Parameters for Testnet (identical structure to mainnet).
    pub fn testnet() -> Self {
        Self {
            base_fee_per_op: 100,
            inclusion_surcharge: 0,
            reconciliation_tolerance_stroops: 1,
        }
    }

    /// Parameters for Futurenet (may carry experimental surcharges).
    pub fn futurenet() -> Self {
        Self {
            base_fee_per_op: 100,
            inclusion_surcharge: 0,
            reconciliation_tolerance_stroops: 1,
        }
    }

    /// Parameters for a local/standalone network (looser tolerance for dev use).
    pub fn local() -> Self {
        Self {
            base_fee_per_op: 100,
            inclusion_surcharge: 0,
            reconciliation_tolerance_stroops: 10,
        }
    }
}

const MAINNET_RPC_URL: &str = "https://soroban-mainnet.stellar.org";
const TESTNET_RPC_URL: &str = "https://soroban-testnet.stellar.org";
const FUTURENET_RPC_URL: &str = "https://rpc-futurenet.stellar.org";
const LOCAL_RPC_URL: &str = "http://127.0.0.1:8000/rpc";

/// Protocol version shipped on mainnet as of the Prism build.
const MAINNET_PROTOCOL_HINT: u32 = crate::SOROBAN_PROTOCOL_VERSION;
/// Testnet typically tracks the same protocol as mainnet.
const TESTNET_PROTOCOL_HINT: u32 = crate::SOROBAN_PROTOCOL_VERSION;
/// Futurenet is a preview network; it usually runs the *next* protocol version.
const FUTURENET_PROTOCOL_HINT: u32 = crate::SOROBAN_PROTOCOL_VERSION + 1;

const MAINNET_PASSPHRASE: &str = "Public Global Stellar Network ; September 2015";
const TESTNET_PASSPHRASE: &str = "Test SDF Network ; September 2015";
const FUTURENET_PASSPHRASE: &str = "Test SDF Future Network ; October 2022";
const LOCAL_PASSPHRASE: &str = "Standalone Network ; February 2017";

const MAINNET_ARCHIVE_URLS: [&str; 1] = ["https://history.stellar.org/prd/core-live/core_live_001"];
const TESTNET_ARCHIVE_URLS: [&str; 1] =
    ["https://history.stellar.org/prd/core-testnet/core_testnet_001"];
const FUTURENET_ARCHIVE_URLS: [&str; 1] = ["https://history-futurenet.stellar.org"];

#[derive(Debug, Clone, PartialEq, Eq, Hash, Default)]
pub enum Network {
    Mainnet,
    #[default]
    Testnet,
    Futurenet,
    Custom(String),
}

impl Network {
    pub const LOCAL: &str = "local";

    pub fn parse(value: &str) -> GratResult<Self> {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            return Err(GratError::ConfigError(
                "network selector cannot be empty".to_string(),
            ));
        }

        let normalized = trimmed.to_ascii_lowercase();
        let network = match normalized.as_str() {
            "mainnet" | "main" | "pubnet" | "public" => Self::Mainnet,
            "testnet" | "test" => Self::Testnet,
            "futurenet" | "future" => Self::Futurenet,
            "local" | "localhost" | "standalone" => Self::Custom(Self::LOCAL.to_string()),
            _ if trimmed.starts_with("http://") || trimmed.starts_with("https://") => {
                Self::Custom(trimmed.to_string())
            }
            _ => Self::Custom(trimmed.to_string()),
        };

        Ok(network)
    }

    pub fn as_key(&self) -> &str {
        match self {
            Self::Mainnet => "mainnet",
            Self::Testnet => "testnet",
            Self::Futurenet => "futurenet",
            Self::Custom(name) => name.as_str(),
        }
    }

    pub fn is_local(&self) -> bool {
        matches!(self, Self::Custom(name) if name.eq_ignore_ascii_case(Self::LOCAL))
    }

    pub fn config(&self) -> NetworkConfig {
        NetworkConfig::for_network(self.clone())
    }

    pub fn passphrase(&self) -> &str {
        match self {
            Self::Mainnet => MAINNET_PASSPHRASE,
            Self::Testnet => TESTNET_PASSPHRASE,
            Self::Futurenet => FUTURENET_PASSPHRASE,
            Self::Custom(_) => LOCAL_PASSPHRASE,
        }
    }

    pub fn default_rpc_url(&self) -> &str {
        match self {
            Self::Mainnet => MAINNET_RPC_URL,
            Self::Testnet => TESTNET_RPC_URL,
            Self::Futurenet => FUTURENET_RPC_URL,
            Self::Custom(_) => LOCAL_RPC_URL,
        }
    }
}

impl fmt::Display for Network {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_key())
    }
}

impl FromStr for Network {
    type Err = GratError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        Self::parse(s)
    }
}

impl Serialize for Network {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(self.as_key())
    }
}

impl<'de> Deserialize<'de> for Network {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        let value = String::deserialize(deserializer)?;
        Self::parse(&value).map_err(serde::de::Error::custom)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetworkConfig {
    pub network: Network,

    pub rpc_url: String,

    pub network_passphrase: String,

    pub archive_urls: Vec<String>,

    pub api_key: Option<String>,

    pub request_timeout_secs: u64,

    #[serde(default)]
    pub no_cache: bool,

    /// Network-specific fee parameters used for fee reconciliation.
    #[serde(default = "NetworkFeeParams::testnet")]
    pub fee_params: NetworkFeeParams,

    /// Expected Soroban protocol version for this network.
    ///
    /// For built-in presets this is derived from the compiled `SOROBAN_PROTOCOL_VERSION`
    /// constant (mainnet/testnet) or `SOROBAN_PROTOCOL_VERSION + 1` (futurenet).
    /// Custom networks default to `None`, meaning no version check is performed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub protocol_version_hint: Option<u32>,
}

// ── Preset sanity-check types ─────────────────────────────────────────────────

/// Outcome of comparing a preset's `protocol_version_hint` against the live
/// `protocolVersion` returned by the RPC node's `getLatestLedger` response.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum SanityCheckOutcome {
    /// The node is unreachable or the check was skipped (no hint configured).
    Skipped {
        reason: String,
    },
    /// The live protocol version matches the preset hint.
    Ok {
        protocol_version: u32,
    },
    /// The live protocol version differs from the preset hint.
    Mismatch {
        expected: u32,
        actual: u32,
    },
}

impl SanityCheckOutcome {
    /// Returns `true` if the check passed or was skipped (non-fatal).
    pub fn is_ok_or_skipped(&self) -> bool {
        matches!(self, Self::Ok { .. } | Self::Skipped { .. })
    }

    /// A one-line human-readable description of the outcome.
    pub fn describe(&self, network_key: &str) -> String {
        match self {
            Self::Skipped { reason } => {
                format!("Preset check for '{network_key}' skipped: {reason}")
            }
            Self::Ok { protocol_version } => format!(
                "Preset check for '{network_key}' passed: RPC reports protocol v{protocol_version}"
            ),
            Self::Mismatch { expected, actual } => format!(
                "Preset mismatch for '{network_key}': expected protocol v{expected}, \
                 RPC reports v{actual}. The preset may be outdated or you may be \
                 pointing at the wrong network."
            ),
        }
    }
}

impl NetworkConfig {
    pub fn testnet() -> Self {
        Self {
            network: Network::Testnet,
            rpc_url: TESTNET_RPC_URL.to_string(),
            network_passphrase: TESTNET_PASSPHRASE.to_string(),
            archive_urls: TESTNET_ARCHIVE_URLS
                .iter()
                .map(|url| (*url).to_string())
                .collect(),
            api_key: None,
            request_timeout_secs: 30,
            no_cache: false,
            fee_params: NetworkFeeParams::testnet(),
            protocol_version_hint: Some(TESTNET_PROTOCOL_HINT),
        }
    }

    pub fn mainnet() -> Self {
        Self {
            network: Network::Mainnet,
            rpc_url: MAINNET_RPC_URL.to_string(),
            network_passphrase: MAINNET_PASSPHRASE.to_string(),
            archive_urls: MAINNET_ARCHIVE_URLS
                .iter()
                .map(|url| (*url).to_string())
                .collect(),
            api_key: None,
            request_timeout_secs: 30,
            no_cache: false,
            fee_params: NetworkFeeParams::mainnet(),
            protocol_version_hint: Some(MAINNET_PROTOCOL_HINT),
        }
    }

    pub fn futurenet() -> Self {
        Self {
            network: Network::Futurenet,
            rpc_url: FUTURENET_RPC_URL.to_string(),
            network_passphrase: FUTURENET_PASSPHRASE.to_string(),
            archive_urls: FUTURENET_ARCHIVE_URLS
                .iter()
                .map(|url| (*url).to_string())
                .collect(),
            api_key: None,
            request_timeout_secs: 30,
            no_cache: false,
            fee_params: NetworkFeeParams::futurenet(),
            protocol_version_hint: Some(FUTURENET_PROTOCOL_HINT),
        }
    }

    pub fn local() -> Self {
        Self {
            network: Network::Custom(Network::LOCAL.to_string()),
            rpc_url: LOCAL_RPC_URL.to_string(),
            network_passphrase: LOCAL_PASSPHRASE.to_string(),
            archive_urls: Vec::new(),
            api_key: None,
            request_timeout_secs: 30,
            no_cache: false,
            fee_params: NetworkFeeParams::local(),
            protocol_version_hint: None,
        }
    }

    pub fn custom(
        network_name: impl Into<String>,
        rpc_url: impl Into<String>,
        passphrase: impl Into<String>,
    ) -> Self {
        Self {
            network: Network::Custom(network_name.into()),
            rpc_url: rpc_url.into(),
            network_passphrase: passphrase.into(),
            archive_urls: Vec::new(),
            api_key: None,
            request_timeout_secs: 30,
            no_cache: false,
            fee_params: NetworkFeeParams::local(),
            protocol_version_hint: None,
        }
    }

    pub fn with_archive_urls(mut self, archive_urls: Vec<String>) -> Self {
        self.archive_urls = archive_urls;
        self
    }

    pub fn for_network(network: Network) -> Self {
        match network {
            Network::Mainnet => Self::mainnet(),
            Network::Testnet => Self::testnet(),
            Network::Futurenet => Self::futurenet(),
            Network::Custom(name) if name.eq_ignore_ascii_case(Network::LOCAL) => Self::local(),
            Network::Custom(name)
                if name.starts_with("http://") || name.starts_with("https://") =>
            {
                Self::custom(name.clone(), name, "")
            }
            Network::Custom(name) => Self::custom(name, "", ""),
        }
    }
}

pub fn resolve_network(network_str: &str) -> NetworkConfig {
    match resolve_network_target(network_str) {
        Ok(network) => NetworkConfig::for_network(network),
        Err(error) => {
            tracing::warn!(%error, network = network_str, "Unknown network, defaulting to testnet");
            NetworkConfig::testnet()
        }
    }
}

pub fn resolve_network_target(network_str: &str) -> GratResult<Network> {
    Network::parse(network_str)
}

pub fn default_network() -> NetworkConfig {
    Network::default().config()
}

#[allow(dead_code)]
pub async fn validate_network(config: &NetworkConfig) -> bool {
    let transport = JsonRpcTransport::new(&config.rpc_url, 0);
    let req = JsonRpcRequest::new(1, "getHealth", GetHealthParams {});
    transport.call::<_, serde_json::Value>(&req).await.is_ok()
}

/// Probe the network's RPC endpoint and compare the reported protocol version
/// against `config.protocol_version_hint`.
///
/// - If the config has no `protocol_version_hint`, the check is skipped.
/// - If the RPC endpoint is unreachable the check is skipped (non-fatal), so
///   that an offline or slow node does not block startup.
/// - If the reported version does not match the hint a [`SanityCheckOutcome::Mismatch`]
///   is returned; the caller decides how to surface this.
///
/// The probe uses `getLatestLedger` because that endpoint returns a
/// `protocolVersion` field on every Soroban RPC node.
pub async fn run_sanity_check(config: &NetworkConfig) -> SanityCheckOutcome {
    let Some(expected) = config.protocol_version_hint else {
        return SanityCheckOutcome::Skipped {
            reason: "no protocol version hint configured".to_string(),
        };
    };

    // Use a short timeout so a dead node does not stall startup.
    let client = match reqwest::ClientBuilder::new()
        .timeout(std::time::Duration::from_secs(5))
        .user_agent(concat!("grat-preset-check/", env!("CARGO_PKG_VERSION")))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            return SanityCheckOutcome::Skipped {
                reason: format!("failed to build HTTP client: {e}"),
            };
        }
    };

    let body = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "getLatestLedger",
        "params": {}
    });

    let response = match client.post(&config.rpc_url).json(&body).send().await {
        Ok(r) => r,
        Err(e) => {
            tracing::debug!(
                network = config.network.as_key(),
                rpc_url = %config.rpc_url,
                error = %e,
                "Preset sanity check: RPC unreachable, skipping"
            );
            return SanityCheckOutcome::Skipped {
                reason: format!("RPC unreachable: {e}"),
            };
        }
    };

    if !response.status().is_success() {
        let status = response.status();
        tracing::debug!(
            network = config.network.as_key(),
            %status,
            "Preset sanity check: unexpected HTTP status, skipping"
        );
        return SanityCheckOutcome::Skipped {
            reason: format!("unexpected HTTP {status}"),
        };
    }

    let text = match response.text().await {
        Ok(t) => t,
        Err(e) => {
            return SanityCheckOutcome::Skipped {
                reason: format!("failed to read response body: {e}"),
            };
        }
    };

    // `getLatestLedger` returns `{ "result": { "protocolVersion": "21", ... } }`
    let parsed: serde_json::Value = match serde_json::from_str(&text) {
        Ok(v) => v,
        Err(e) => {
            return SanityCheckOutcome::Skipped {
                reason: format!("failed to parse JSON: {e}"),
            };
        }
    };

    // protocolVersion is a string in the Soroban RPC spec.
    let version_str = parsed
        .pointer("/result/protocolVersion")
        .and_then(serde_json::Value::as_str);

    let actual = match version_str.and_then(|s| s.parse::<u32>().ok()) {
        Some(v) => v,
        None => {
            return SanityCheckOutcome::Skipped {
                reason: "protocolVersion missing or non-numeric in getLatestLedger response"
                    .to_string(),
            };
        }
    };

    if actual == expected {
        SanityCheckOutcome::Ok {
            protocol_version: actual,
        }
    } else {
        tracing::warn!(
            network = config.network.as_key(),
            expected,
            actual,
            "Preset protocol version mismatch"
        );
        SanityCheckOutcome::Mismatch { expected, actual }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_builtin_network_aliases() {
        assert_eq!(Network::parse("main").unwrap(), Network::Mainnet);
        assert_eq!(Network::parse("testnet").unwrap(), Network::Testnet);
        assert_eq!(Network::parse("future").unwrap(), Network::Futurenet);
    }

    #[test]
    fn parses_local_aliases_as_custom_local_network() {
        assert_eq!(
            Network::parse("standalone").unwrap(),
            Network::Custom(Network::LOCAL.to_string())
        );
        assert!(Network::parse("local").unwrap().is_local());
    }

    #[test]
    fn resolves_local_network_defaults() {
        let config = resolve_network("local");

        assert!(config.network.is_local());
        assert_eq!(config.rpc_url, LOCAL_RPC_URL);
        assert_eq!(config.network_passphrase, LOCAL_PASSPHRASE);
        assert!(config.archive_urls.is_empty());
    }

    #[test]
    fn resolves_custom_rpc_url_without_losing_identity() {
        let rpc_url = "http://127.0.0.1:9000/rpc";
        let config = resolve_network(rpc_url);

        assert_eq!(config.network, Network::Custom(rpc_url.to_string()));
        assert_eq!(config.rpc_url, rpc_url);
        assert!(config.network_passphrase.is_empty());
    }

    #[test]
    fn network_configs_carry_correct_fee_params() {
        let mainnet = NetworkConfig::mainnet();
        assert_eq!(mainnet.fee_params.base_fee_per_op, 100);
        assert_eq!(mainnet.fee_params.reconciliation_tolerance_stroops, 1);

        let testnet = NetworkConfig::testnet();
        assert_eq!(testnet.fee_params.base_fee_per_op, 100);

        let local = NetworkConfig::local();
        assert_eq!(local.fee_params.reconciliation_tolerance_stroops, 10);
    }

    #[test]
    fn serializes_network_as_string_key() {
        let serialized = serde_json::to_string(&Network::Custom("local-dev".to_string()))
            .expect("network should serialize");
        assert_eq!(serialized, "\"local-dev\"");

        let parsed: Network = serde_json::from_str("\"testnet\"").expect("network should parse");
        assert_eq!(parsed, Network::Testnet);
    }

    // ── Preset protocol version hints ─────────────────────────────────────────

    #[test]
    fn preset_constructors_populate_protocol_hints() {
        assert!(
            NetworkConfig::mainnet().protocol_version_hint.is_some(),
            "mainnet preset must carry a protocol version hint"
        );
        assert!(
            NetworkConfig::testnet().protocol_version_hint.is_some(),
            "testnet preset must carry a protocol version hint"
        );
        assert!(
            NetworkConfig::futurenet().protocol_version_hint.is_some(),
            "futurenet preset must carry a protocol version hint"
        );
    }

    #[test]
    fn local_and_custom_presets_have_no_protocol_hint() {
        assert!(
            NetworkConfig::local().protocol_version_hint.is_none(),
            "local preset should not assert a specific protocol version"
        );
        let custom = NetworkConfig::custom("devnet", "http://localhost:9000/rpc", "dev passphrase");
        assert!(
            custom.protocol_version_hint.is_none(),
            "custom network should not assert a specific protocol version"
        );
    }

    #[test]
    fn futurenet_hint_is_one_ahead_of_mainnet() {
        let mainnet_hint = NetworkConfig::mainnet().protocol_version_hint.unwrap();
        let futurenet_hint = NetworkConfig::futurenet().protocol_version_hint.unwrap();
        assert_eq!(
            futurenet_hint,
            mainnet_hint + 1,
            "futurenet hint must be exactly one protocol version ahead of mainnet"
        );
    }

    #[test]
    fn protocol_version_hint_survives_serde_roundtrip() {
        let config = NetworkConfig::futurenet();
        let json = serde_json::to_string(&config).expect("futurenet config should serialize");
        let roundtripped: NetworkConfig =
            serde_json::from_str(&json).expect("futurenet config should deserialize");
        assert_eq!(
            roundtripped.protocol_version_hint,
            config.protocol_version_hint
        );
    }

    #[test]
    fn protocol_version_hint_absent_field_deserializes_as_none() {
        // Configs written before the hint field was added must still load without error.
        let json = r#"{
            "network": "testnet",
            "rpc_url": "https://soroban-testnet.stellar.org",
            "network_passphrase": "Test SDF Network ; September 2015",
            "archive_urls": [],
            "api_key": null,
            "request_timeout_secs": 30
        }"#;
        let config: NetworkConfig = serde_json::from_str(json)
            .expect("config without protocol_version_hint should still deserialize");
        assert!(
            config.protocol_version_hint.is_none(),
            "missing field must deserialize as None"
        );
    }

    // ── SanityCheckOutcome helper methods ─────────────────────────────────────

    #[test]
    fn sanity_check_outcome_ok_is_ok_or_skipped() {
        assert!(SanityCheckOutcome::Ok { protocol_version: 21 }.is_ok_or_skipped());
    }

    #[test]
    fn sanity_check_outcome_skipped_is_ok_or_skipped() {
        assert!(SanityCheckOutcome::Skipped {
            reason: "no hint".to_string()
        }
        .is_ok_or_skipped());
    }

    #[test]
    fn sanity_check_outcome_mismatch_is_not_ok_or_skipped() {
        assert!(!SanityCheckOutcome::Mismatch {
            expected: 21,
            actual: 22
        }
        .is_ok_or_skipped());
    }

    #[test]
    fn sanity_check_outcome_describe_includes_network_key() {
        let outcome = SanityCheckOutcome::Mismatch {
            expected: 21,
            actual: 22,
        };
        let desc = outcome.describe("futurenet");
        assert!(desc.contains("futurenet"), "description must name the network");
        assert!(desc.contains("21"), "description must name expected version");
        assert!(desc.contains("22"), "description must name actual version");
    }

    #[test]
    fn sanity_check_outcome_ok_describe_includes_version() {
        let outcome = SanityCheckOutcome::Ok { protocol_version: 21 };
        let desc = outcome.describe("mainnet");
        assert!(desc.contains("mainnet"));
        assert!(desc.contains("21"));
    }
}
