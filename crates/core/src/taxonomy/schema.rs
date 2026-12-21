use serde::{Deserialize, Serialize};

// ---------------------------------------------------------------------------
// Severity
// ---------------------------------------------------------------------------

/// The severity level of a taxonomy entry.
///
/// This is an enum so the linter can reject any value that is not one of the
/// four canonical labels without a stringly-typed runtime check.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Severity {
    /// A hard failure that aborts the transaction.
    Error,
    /// A degraded-but-non-fatal condition worth flagging.
    Warning,
    /// A diagnostic signal that does not block execution.
    Info,
    /// An unrecoverable internal host failure.
    Fatal,
}

impl std::fmt::Display for Severity {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Error => write!(f, "Error"),
            Self::Warning => write!(f, "Warning"),
            Self::Info => write!(f, "Info"),
            Self::Fatal => write!(f, "Fatal"),
        }
    }
}

// ---------------------------------------------------------------------------
// Suggestion structure
// ---------------------------------------------------------------------------

/// A single reference link attached to a suggestion.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SuggestionLink {
    /// Human-readable label shown in the UI.
    pub label: String,
    /// Fully-qualified URL.
    pub url: String,
}

/// Structured suggestion attached to a [`TaxonomyEntry`].
///
/// `description` mirrors the legacy flat field and remains required so that
/// existing consumers continue to work.  `steps` and `links` are optional
/// additions that callers may use to render richer output.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TaxonomyFix {
    /// Short summary of the fix (required, matches legacy `description` semantics).
    pub description: String,

    /// Difficulty classification for the fix.
    pub difficulty: String,

    /// Whether applying this fix requires a protocol upgrade.
    pub requires_upgrade: bool,

    /// Optional code example illustrating the fix.
    pub example: Option<String>,

    /// Optional stable identifier for this suggestion.
    pub id: Option<String>,

    /// Optional machine-readable remedy code.
    pub remedy_code: Option<String>,

    /// Ordered action steps the developer should take (optional).
    #[serde(default)]
    pub steps: Vec<String>,

    /// Reference links relevant to this suggestion (optional).
    #[serde(default)]
    pub links: Vec<SuggestionLink>,
}

// ---------------------------------------------------------------------------
// Cause
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TaxonomyCause {
    pub description: String,

    pub likelihood: String,
}

// ---------------------------------------------------------------------------
// Taxonomy entry
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TaxonomyEntry {
    pub id: String,

    pub category: ErrorCategory,

    pub code: u32,

    pub name: String,

    /// Severity of this error. Using the [`Severity`] enum ensures only the
    /// four canonical values (`Error`, `Warning`, `Info`, `Fatal`) are accepted
    /// during TOML deserialization, so invalid values are caught at parse time
    /// before the linter's own checks run.
    pub severity: Severity,

    pub since_protocol: Option<u32>,

    pub deprecated_protocol: Option<u32>,

    pub summary: String,

    pub detailed_explanation: String,

    #[serde(default)]
    pub common_causes: Vec<TaxonomyCause>,

    #[serde(default)]
    pub suggested_fixes: Vec<TaxonomyFix>,

    #[serde(default)]
    pub related_errors: Vec<String>,

    pub source_file: Option<String>,

    pub source_line: Option<u32>,

    pub documentation_url: Option<String>,
}

// ---------------------------------------------------------------------------
// Category
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum ErrorCategory {
    Budget,
    Storage,
    Auth,
    Context,
    Value,
    Object,
    Crypto,
    Contract,
    Wasm,
    Events,
}

impl std::fmt::Display for ErrorCategory {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Budget => write!(f, "Budget"),
            Self::Storage => write!(f, "Storage"),
            Self::Auth => write!(f, "Auth"),
            Self::Context => write!(f, "Context"),
            Self::Value => write!(f, "Value"),
            Self::Object => write!(f, "Object"),
            Self::Crypto => write!(f, "Crypto"),
            Self::Contract => write!(f, "Contract"),
            Self::Wasm => write!(f, "WASM"),
            Self::Events => write!(f, "Events"),
        }
    }
}

// ---------------------------------------------------------------------------
// File-level schema
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TaxonomySchema {
    pub category: CategoryMeta,
    pub errors: Vec<TaxonomyEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CategoryMeta {
    pub name: String,
    pub description: String,
    pub source_module: String,
}
