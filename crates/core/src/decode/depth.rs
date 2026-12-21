//! Shared recursion ceiling for `ScVal` decoding.
//!
//! Every decoder in this crate walks trees: the *value* tree (`ScVal` Vecs,
//! Maps, contract instances) and the *type* tree derived from a contract's
//! ABI spec (`Option<T>`, `Vec<T>`, `Map<K, V>`, structs, unions). Both trees
//! are recursive, and both can be driven arbitrarily deep by input we do not
//! control — a hostile or corrupt transaction payload, or a contract spec that
//! declares deeply nested (or even self-referential) types.
//!
//! Recursion driven by untrusted input is a stack-exhaustion hazard: a single
//! malicious value could abort the whole process instead of producing a
//! diagnostic. This module therefore owns one ceiling, [`MAX_SCVAL_DEPTH`],
//! that every recursive decoder consults, plus the classified error
//! ([`DecodeError::DepthLimitExceeded`]) reported when it is crossed.
//!
//! # The ceiling
//!
//! [`MAX_SCVAL_DEPTH`] is `100`.
//!
//! The number is a safety margin, not a protocol limit. Legitimate contract
//! state nests a handful of levels — a struct of vecs of maps of options is
//! already unusual at ten. No Soroban SDK builds values remotely close to a
//! hundred levels deep, while a hostile payload can encode thousands of
//! levels in a few kilobytes by nesting single-element vecs. One hundred
//! keeps every well-formed contract value decodable with two orders of
//! magnitude of headroom, and bounds native stack usage of the guarded walks
//! at a level far below the default thread stack, even for the frames-heavy
//! spec-driven decoders.
//!
//! # Classification
//!
//! Crossing the ceiling is a *classified* failure, not a crash and not a
//! silent truncation:
//!
//! - Fallible entry points ([`crate::decode::recursive_decoder::
//!   RecursiveTypeDecoder::try_decode`]) return
//!   [`DecodeError::DepthLimitExceeded`] so callers can distinguish a
//!   hostile payload from a decode that merely lost type information.
//! - The crate-wide [`crate::error::GratError`] gains a matching
//!   [`crate::error::GratError::DecodeDepthLimitExceeded`] variant via
//!   `From<DecodeError>`.
//! - Infallible renderers (which must always produce JSON) embed
//!   [`DecodeError::to_marker`] in place of the runaway subtree. The marker
//!   keeps the historical `"__truncated__": true` key so existing consumers,
//!   including the JSON→`ScVal` round-trip in
//!   [`crate::decode::json_to_scval`], keep recognising it, and adds the
//!   structured `"decode_error"` block describing the classified cause.

use serde_json::{json, Value};

/// Maximum `ScVal` nesting depth any decoder in this crate will descend into.
///
/// See the [module documentation](self) for how the number was chosen and
/// what happens when a payload nests deeper than this.
pub const MAX_SCVAL_DEPTH: usize = 100;

/// Classified decoding failures surfaced by the recursive decoders.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DecodeError {
    /// The value or spec tree nested deeper than [`MAX_SCVAL_DEPTH`].
    ///
    /// `depth` is the nesting level at which decoding stopped and `limit` is
    /// the ceiling that stopped it.
    DepthLimitExceeded {
        /// Nesting level reached when decoding bailed out.
        depth: usize,
        /// The ceiling that was crossed.
        limit: usize,
    },
}

impl std::fmt::Display for DecodeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::DepthLimitExceeded { depth, limit } => write!(
                f,
                "decode aborted: nesting depth {depth} exceeded the ceiling of {limit}"
            ),
        }
    }
}

impl std::error::Error for DecodeError {}

impl From<DecodeError> for crate::error::GratError {
    fn from(err: DecodeError) -> Self {
        match err {
            DecodeError::DepthLimitExceeded { depth, limit } => {
                crate::error::GratError::DecodeDepthLimitExceeded { depth, limit }
            }
        }
    }
}

impl DecodeError {
    /// The error kind tag embedded in [`DecodeError::to_marker`].
    pub fn kind(&self) -> &'static str {
        match self {
            Self::DepthLimitExceeded { .. } => "DepthLimitExceeded",
        }
    }

    /// JSON stand-in for a subtree that could not be decoded within the
    /// recursion ceiling.
    ///
    /// Renderers that cannot fail (their signature returns `serde_json::
    /// Value`, not a `Result`) embed this marker in place of the offending
    /// subtree. It is self-describing so downstream tooling can tell a
    /// hostile payload apart from an ordinary decode fallback.
    pub fn to_marker(&self) -> Value {
        match self {
            Self::DepthLimitExceeded { depth, limit } => json!({
                "__truncated__": true,
                "reason": format!("max recursion depth ({limit}) exceeded at depth {depth}"),
                "decode_error": {
                    "kind": self.kind(),
                    "depth": depth,
                    "limit": limit,
                },
            }),
        }
    }
}

/// Returns the classified depth error when `depth` is past the ceiling.
///
/// Every recursive decoder calls this before descending, so the ceiling is
/// enforced in exactly one place and tested against exactly one constant.
#[must_use]
pub fn depth_exceeded(depth: usize) -> Option<DecodeError> {
    (depth > MAX_SCVAL_DEPTH).then(|| DecodeError::DepthLimitExceeded {
        depth,
        limit: MAX_SCVAL_DEPTH,
    })
}

/// JSON marker for a subtree nested past [`MAX_SCVAL_DEPTH`].
///
/// Convenience wrapper over [`DecodeError::to_marker`] for renderers that
/// have a depth counter in hand and no need to surface the `Result`.
#[must_use]
pub fn depth_exceeded_marker(depth: usize) -> Value {
    depth_exceeded(depth).map_or_else(|| Value::Null, |err| err.to_marker())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn depth_check_triggers_only_past_the_ceiling() {
        assert!(depth_exceeded(MAX_SCVAL_DEPTH - 1).is_none());
        assert!(depth_exceeded(MAX_SCVAL_DEPTH).is_none());
        assert_eq!(
            depth_exceeded(MAX_SCVAL_DEPTH + 1),
            Some(DecodeError::DepthLimitExceeded {
                depth: MAX_SCVAL_DEPTH + 1,
                limit: MAX_SCVAL_DEPTH,
            })
        );
    }

    #[test]
    fn marker_carries_the_historical_truncation_flag_and_the_classified_error() {
        let marker = depth_exceeded_marker(MAX_SCVAL_DEPTH + 1);
        assert_eq!(marker["__truncated__"], json!(true));
        assert_eq!(
            marker["decode_error"]["kind"],
            json!("DepthLimitExceeded")
        );
        assert_eq!(marker["decode_error"]["limit"], json!(MAX_SCVAL_DEPTH));
    }

    #[test]
    fn error_converts_into_the_crate_wide_variant() {
        let err = DecodeError::DepthLimitExceeded {
            depth: 42,
            limit: MAX_SCVAL_DEPTH,
        };
        let grat = crate::error::GratError::from(err.clone());
        assert!(grat.to_string().contains("42"));
        assert!(grat.to_string().contains("100"));
        assert_eq!(err.kind(), "DepthLimitExceeded");
    }
}
