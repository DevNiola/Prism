//! Contract-spec-aware decoding for Soroban enum values.
//!
//! Soroban encodes simple enum values as a discriminant (`u32`) or a symbol,
//! while variants carrying data are represented as a vector whose first item
//! is the variant symbol. This module keeps that wire-format knowledge out of
//! the generic `ScVal` renderer and exposes a small reusable decoder.
//!
//! ## UDT-backed error resolution
//!
//! Contracts built with the soroban-sdk `#[contracterror]` macro on a plain
//! enum emit a `UdtEnumV0` spec entry instead of a `UdtErrorEnumV0` entry.
//! [`EnumDecoder::decode_error_code`] handles that case by scanning the
//! provided `ContractEnumDef` slices and returning the variant name (or a
//! numeric fallback with an explanatory note when no match exists).

use crate::decode::scval_to_json::scval_to_json;
use crate::spec::decoder::{ContractEnumDef, ContractUnionDef};
use serde_json::{json, Value};
use stellar_xdr::curr::ScVal;

/// Decodes a contract enum using the variant names from its contract spec.
#[derive(Debug, Clone, Copy, Default)]
pub struct EnumDecoder;

impl EnumDecoder {
    /// Creates an enum decoder.
    pub const fn new() -> Self {
        Self
    }

    /// Checks if an enum definition represents a Soroban `Option` pattern.
    pub fn is_option_enum(enum_def: &ContractEnumDef) -> bool {
        if enum_def.name.eq_ignore_ascii_case("Option") {
            return true;
        }
        let has_none = enum_def
            .cases
            .iter()
            .any(|c| c.name.eq_ignore_ascii_case("None"));
        let has_some = enum_def
            .cases
            .iter()
            .any(|c| c.name.eq_ignore_ascii_case("Some"));
        has_none && has_some && enum_def.cases.len() == 2
    }

    /// Checks if an enum definition represents a Soroban `Result` pattern.
    pub fn is_result_enum(enum_def: &ContractEnumDef) -> bool {
        if enum_def.name.eq_ignore_ascii_case("Result") {
            return true;
        }
        let has_ok = enum_def
            .cases
            .iter()
            .any(|c| c.name.eq_ignore_ascii_case("Ok"));
        let has_err = enum_def
            .cases
            .iter()
            .any(|c| c.name.eq_ignore_ascii_case("Err"));
        has_ok && has_err && enum_def.cases.len() == 2
    }

    /// Decodes an enum value into a human-readable JSON representation.
    ///
    /// Unknown discriminants and variant heads are deliberately preserved via
    /// the normal dynamic renderer instead of being silently discarded. A
    /// payload-free variant is rendered as its name; a variant with one or
    /// more payload values is rendered as `{ "Variant": payload }`.
    pub fn decode(&self, val: &ScVal, enum_def: &ContractEnumDef) -> Value {
        // Special handling for Option pattern
        if Self::is_option_enum(enum_def) {
            return self.decode_option(val, enum_def);
        }

        // Special handling for Result pattern
        if Self::is_result_enum(enum_def) {
            return self.decode_result(val, enum_def);
        }

        match val {
            ScVal::U32(discriminant) => enum_def
                .cases
                .iter()
                .find(|case| case.value == *discriminant)
                .map_or_else(|| json!(*discriminant), |case| json!(case.name)),
            ScVal::I32(discriminant) if *discriminant >= 0 => {
                #[allow(clippy::cast_sign_loss)]
                let discriminant = *discriminant as u32;
                enum_def
                    .cases
                    .iter()
                    .find(|case| case.value == discriminant)
                    .map_or_else(|| json!(*discriminant), |case| json!(case.name))
            }
            ScVal::Symbol(symbol) => json!(symbol.to_string()),
            ScVal::String(string) => json!(string.to_string()),
            ScVal::Vec(Some(values)) if !values.is_empty() => {
                let Some(variant_name) = variant_name(&values[0]) else {
                    return scval_to_json(val, None);
                };

                if !enum_def.cases.iter().any(|case| case.name == variant_name) {
                    return scval_to_json(val, None);
                }

                let payload: Vec<Value> =
                    values[1..].iter().map(|v| scval_to_json(v, None)).collect();
                match payload.as_slice() {
                    [] => json!(variant_name),
                    [value] => json!({ variant_name: value }),
                    _ => json!({ variant_name: payload }),
                }
            }
            _ => scval_to_json(val, None),
        }
    }

    /// Decodes an `Option` enum value, returning `{ "None": null }` or `{ "Some": value }`.
    pub fn decode_option(&self, val: &ScVal, _enum_def: &ContractEnumDef) -> Value {
        match val {
            ScVal::Void => json!({ "None": null }),
            ScVal::Vec(Some(values)) if !values.is_empty() => {
                if let Some(name) = variant_name(&values[0]) {
                    if name.eq_ignore_ascii_case("None") {
                        return json!({ "None": null });
                    }
                    if name.eq_ignore_ascii_case("Some") {
                        let inner = if values.len() > 1 {
                            scval_to_json(&values[1], None)
                        } else {
                            Value::Null
                        };
                        return json!({ "Some": inner });
                    }
                }
                json!({ "Some": scval_to_json(val, None) })
            }
            ScVal::Symbol(s) if s.to_string().eq_ignore_ascii_case("None") => {
                json!({ "None": null })
            }
            other => json!({ "Some": scval_to_json(other, None) }),
        }
    }

    /// Decodes a `Result` enum value, returning `{ "Ok": value }` or `{ "Err": error }`.
    pub fn decode_result(&self, val: &ScVal, _enum_def: &ContractEnumDef) -> Value {
        match val {
            ScVal::Error(err) => json!({ "Err": format!("{err:?}") }),
            ScVal::Vec(Some(values)) if !values.is_empty() => {
                if let Some(name) = variant_name(&values[0]) {
                    if name.eq_ignore_ascii_case("Err") {
                        let inner = if values.len() > 1 {
                            scval_to_json(&values[1], None)
                        } else {
                            Value::Null
                        };
                        return json!({ "Err": inner });
                    }
                    if name.eq_ignore_ascii_case("Ok") {
                        let inner = if values.len() > 1 {
                            scval_to_json(&values[1], None)
                        } else {
                            Value::Null
                        };
                        return json!({ "Ok": inner });
                    }
                }
                json!({ "Ok": scval_to_json(val, None) })
            }
            other => json!({ "Ok": scval_to_json(other, None) }),
        }
    }

    /// Resolves a numeric error code to a human-readable name by scanning the
    /// provided UDT enum definitions.
    ///
    /// This covers the soroban-sdk `#[contracterror]` pattern where the SDK
    /// emits a `UdtEnumV0` spec entry (landed in `spec.enums`) instead of a
    /// `UdtErrorEnumV0` entry (`spec.errors`).
    ///
    /// Returns `"EnumName::CaseName"` on a match.  When `udt_enums` is empty
    /// or no case carries the given discriminant the method returns a string
    /// like `"#42 (unresolved)"` so callers always receive a displayable value
    /// and never panic.
    pub fn decode_error_code_from_udt_enums(
        error_code: u32,
        udt_enums: &[ContractEnumDef],
    ) -> String {
        for enum_def in udt_enums {
            if let Some(case) = enum_def.cases.iter().find(|c| c.value == error_code) {
                return format!("{}::{}", enum_def.name, case.name);
            }
        }
        format!("#{error_code} (unresolved)")
    }

    /// Resolves a numeric error code from a UDT union where each void case's
    /// **0-based index** is used as the wire discriminant (soroban-sdk style).
    ///
    /// Returns `"UnionName::CaseName"` on a match, or `"#N (unresolved)"` as a
    /// safe fallback that never panics.
    pub fn decode_error_code_from_udt_unions(
        error_code: u32,
        udt_unions: &[ContractUnionDef],
    ) -> String {
        for union_def in udt_unions {
            if let Some(case) = union_def
                .cases
                .iter()
                .enumerate()
                .find(|(idx, _)| *idx as u32 == error_code)
                .map(|(_, c)| c)
            {
                return format!("{}::{}", union_def.name, case.name);
            }
        }
        format!("#{error_code} (unresolved)")
    }

    /// Decodes a UDT enum `ScVal` into a JSON representation, additionally
    /// consulting `udt_enums` and `udt_unions` to resolve the error code when
    /// a plain `U32` discriminant is encountered that is not present in
    /// `enum_def.cases`.
    ///
    /// This handles the case where the runtime emits a bare `ScVal::U32` for
    /// a contract error that is defined as a UDT enum (soroban-sdk style) rather
    /// than a `UdtErrorEnumV0`.
    pub fn decode_with_udt_fallback(
        &self,
        val: &ScVal,
        enum_def: &ContractEnumDef,
        udt_enums: &[ContractEnumDef],
        udt_unions: &[ContractUnionDef],
    ) -> Value {
        // Try the primary path first.
        let primary = self.decode(val, enum_def);

        // If the primary path returned a bare integer, attempt UDT resolution.
        if let (ScVal::U32(code) | ScVal::I32(_), Value::Number(_)) = (val, &primary) {
            let code = match val {
                ScVal::U32(n) => *n,
                ScVal::I32(n) if *n >= 0 => {
                    #[allow(clippy::cast_sign_loss)]
                    (*n as u32)
                }
                _ => return primary,
            };

            // Try UDT enums first.
            for udt in udt_enums {
                if let Some(case) = udt.cases.iter().find(|c| c.value == code) {
                    return json!(format!("{}::{}", udt.name, case.name));
                }
            }

            // Then try UDT unions by index.
            for union_def in udt_unions {
                if let Some(case) = union_def
                    .cases
                    .iter()
                    .enumerate()
                    .find(|(idx, _)| *idx as u32 == code)
                    .map(|(_, c)| c)
                {
                    return json!(format!("{}::{}", union_def.name, case.name));
                }
            }
        }

        primary
    }
}

fn variant_name(value: &ScVal) -> Option<String> {
    match value {
        ScVal::Symbol(symbol) => Some(symbol.to_string()),
        ScVal::String(string) => Some(string.to_string()),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::spec::decoder::{ContractEnumCase, ContractEnumDef, ContractUnionCase, ContractUnionDef};
    use stellar_xdr::curr::{ScSymbol, ScVec};

    fn enum_def() -> ContractEnumDef {
        ContractEnumDef {
            name: "Outcome".to_string(),
            cases: vec![
                ContractEnumCase {
                    name: "Success".to_string(),
                    value: 0,
                    doc: None,
                },
                ContractEnumCase {
                    name: "Error".to_string(),
                    value: 1,
                    doc: None,
                },
            ],
            doc: None,
        }
    }

    fn option_enum_def() -> ContractEnumDef {
        ContractEnumDef {
            name: "Option".to_string(),
            cases: vec![
                ContractEnumCase {
                    name: "None".to_string(),
                    value: 0,
                    doc: None,
                },
                ContractEnumCase {
                    name: "Some".to_string(),
                    value: 1,
                    doc: None,
                },
            ],
            doc: None,
        }
    }

    fn result_enum_def() -> ContractEnumDef {
        ContractEnumDef {
            name: "Result".to_string(),
            cases: vec![
                ContractEnumCase {
                    name: "Ok".to_string(),
                    value: 0,
                    doc: None,
                },
                ContractEnumCase {
                    name: "Err".to_string(),
                    value: 1,
                    doc: None,
                },
            ],
            doc: None,
        }
    }

    fn symbol(value: &str) -> ScVal {
        ScVal::Symbol(ScSymbol(value.try_into().unwrap()))
    }

    #[test]
    fn test_option_enum_decoding_none_and_some() {
        let decoder = EnumDecoder::new();
        let opt_def = option_enum_def();

        let none_val = ScVal::Void;
        let decoded_none = decoder.decode(&none_val, &opt_def);
        assert_eq!(decoded_none, json!({ "None": null }));

        let some_val = ScVal::U32(42);
        let decoded_some = decoder.decode(&some_val, &opt_def);
        assert_eq!(decoded_some, json!({ "Some": 42 }));
    }

    #[test]
    fn test_result_enum_decoding_ok_and_err() {
        let decoder = EnumDecoder::new();
        let res_def = result_enum_def();

        let ok_vec = ScVal::Vec(Some(
            vec![
                ScVal::Symbol(ScSymbol("Ok".try_into().unwrap())),
                ScVal::U32(100),
            ]
            .try_into()
            .unwrap(),
        ));
        let decoded_ok = decoder.decode(&ok_vec, &res_def);
        assert_eq!(decoded_ok, json!({ "Ok": 100 }));

        let err_vec = ScVal::Vec(Some(
            vec![
                ScVal::Symbol(ScSymbol("Err".try_into().unwrap())),
                ScVal::Symbol(ScSymbol("NotFound".try_into().unwrap())),
            ]
            .try_into()
            .unwrap(),
        ));
        let decoded_err = decoder.decode(&err_vec, &res_def);
        assert_eq!(decoded_err, json!({ "Err": "NotFound" }));
    }

    fn symbol(value: &str) -> ScVal {
        ScVal::Symbol(ScSymbol(value.try_into().unwrap()))
    }

    #[test]
    fn decodes_integer_discriminants_to_variant_names() {
        let decoder = EnumDecoder::new();
        assert_eq!(
            decoder.decode(&ScVal::U32(0), &enum_def()),
            json!("Success")
        );
        assert_eq!(decoder.decode(&ScVal::I32(1), &enum_def()), json!("Error"));
    }

    #[test]
    fn decodes_symbol_head_and_payload() {
        let value = ScVal::Vec(Some(ScVec(
            vec![symbol("Error"), ScVal::U32(42)].try_into().unwrap(),
        )));
        assert_eq!(
            EnumDecoder::new().decode(&value, &enum_def()),
            json!({ "Error": 42 })
        );
    }

    #[test]
    fn decodes_payload_free_symbol_head() {
        let value = ScVal::Vec(Some(ScVec(vec![symbol("Success")].try_into().unwrap())));
        assert_eq!(
            EnumDecoder::new().decode(&value, &enum_def()),
            json!("Success")
        );
    }

    #[test]
    fn preserves_unknown_discriminants_and_heads() {
        let decoder = EnumDecoder::new();
        assert_eq!(decoder.decode(&ScVal::U32(99), &enum_def()), json!(99));
        let unknown = ScVal::Vec(Some(ScVec(vec![symbol("Other")].try_into().unwrap())));
        assert_eq!(decoder.decode(&unknown, &enum_def()), json!(["Other"]));
    }

    // ── UDT-backed error resolution ───────────────────────────────────────

    fn contract_error_udt_enum() -> ContractEnumDef {
        ContractEnumDef {
            name: "ContractError".to_string(),
            cases: vec![
                ContractEnumCase {
                    name: "NotFound".to_string(),
                    value: 1,
                    doc: Some("Resource not found".to_string()),
                },
                ContractEnumCase {
                    name: "Unauthorized".to_string(),
                    value: 2,
                    doc: Some("Caller is not authorized".to_string()),
                },
                ContractEnumCase {
                    name: "InvalidAmount".to_string(),
                    value: 3,
                    doc: None,
                },
            ],
            doc: None,
        }
    }

    fn error_union_def() -> ContractUnionDef {
        ContractUnionDef {
            name: "ErrorKind".to_string(),
            cases: vec![
                ContractUnionCase {
                    name: "Ok".to_string(),
                    doc: None,
                    value_types: None,
                    fields: None,
                },
                ContractUnionCase {
                    name: "Overflow".to_string(),
                    doc: Some("Arithmetic overflow".to_string()),
                    value_types: None,
                    fields: None,
                },
                ContractUnionCase {
                    name: "DivByZero".to_string(),
                    doc: None,
                    value_types: None,
                    fields: None,
                },
            ],
            doc: None,
        }
    }

    #[test]
    fn udt_enum_error_code_resolves_to_qualified_name() {
        let udt = contract_error_udt_enum();
        assert_eq!(
            EnumDecoder::decode_error_code_from_udt_enums(1, &[udt.clone()]),
            "ContractError::NotFound"
        );
        assert_eq!(
            EnumDecoder::decode_error_code_from_udt_enums(2, &[udt.clone()]),
            "ContractError::Unauthorized"
        );
        assert_eq!(
            EnumDecoder::decode_error_code_from_udt_enums(3, &[udt]),
            "ContractError::InvalidAmount"
        );
    }

    #[test]
    fn udt_enum_unknown_code_returns_unresolved_note() {
        let result = EnumDecoder::decode_error_code_from_udt_enums(99, &[contract_error_udt_enum()]);
        assert_eq!(result, "#99 (unresolved)");
    }

    #[test]
    fn udt_enum_empty_slice_returns_unresolved_note() {
        let result = EnumDecoder::decode_error_code_from_udt_enums(1, &[]);
        assert_eq!(result, "#1 (unresolved)");
    }

    #[test]
    fn udt_union_error_code_resolves_by_index() {
        let union = error_union_def();
        // Index 0 → "Ok", index 1 → "Overflow", index 2 → "DivByZero"
        assert_eq!(
            EnumDecoder::decode_error_code_from_udt_unions(0, &[union.clone()]),
            "ErrorKind::Ok"
        );
        assert_eq!(
            EnumDecoder::decode_error_code_from_udt_unions(1, &[union.clone()]),
            "ErrorKind::Overflow"
        );
        assert_eq!(
            EnumDecoder::decode_error_code_from_udt_unions(2, &[union]),
            "ErrorKind::DivByZero"
        );
    }

    #[test]
    fn udt_union_unknown_index_returns_unresolved_note() {
        let result = EnumDecoder::decode_error_code_from_udt_unions(99, &[error_union_def()]);
        assert_eq!(result, "#99 (unresolved)");
    }

    #[test]
    fn udt_union_empty_slice_returns_unresolved_note() {
        let result = EnumDecoder::decode_error_code_from_udt_unions(1, &[]);
        assert_eq!(result, "#1 (unresolved)");
    }

    #[test]
    fn decode_with_udt_fallback_resolves_unknown_discriminant_via_udt_enum() {
        let decoder = EnumDecoder::new();
        // enum_def has cases 0 and 1; code 2 is unknown so primary decode returns `2`.
        let udt = contract_error_udt_enum(); // has code 2 → "Unauthorized"
        let result = decoder.decode_with_udt_fallback(
            &ScVal::U32(2),
            &enum_def(),
            &[udt],
            &[],
        );
        assert_eq!(result, json!("ContractError::Unauthorized"));
    }

    #[test]
    fn decode_with_udt_fallback_resolves_unknown_discriminant_via_udt_union() {
        let decoder = EnumDecoder::new();
        // enum_def has cases 0 and 1; code 2 is unknown.
        let union = error_union_def(); // index 2 → "DivByZero"
        let result = decoder.decode_with_udt_fallback(
            &ScVal::U32(2),
            &enum_def(),
            &[],
            &[union],
        );
        assert_eq!(result, json!("ErrorKind::DivByZero"));
    }

    #[test]
    fn decode_with_udt_fallback_known_code_uses_primary_path() {
        let decoder = EnumDecoder::new();
        // Code 0 is in enum_def as "Success"; UDT path should not override it.
        let result = decoder.decode_with_udt_fallback(
            &ScVal::U32(0),
            &enum_def(),
            &[contract_error_udt_enum()],
            &[error_union_def()],
        );
        assert_eq!(result, json!("Success"));
    }

    #[test]
    fn decode_with_udt_fallback_fully_unknown_returns_number() {
        let decoder = EnumDecoder::new();
        // Code 99 is not in enum_def, not in UDT enums, not in unions.
        let result = decoder.decode_with_udt_fallback(
            &ScVal::U32(99),
            &enum_def(),
            &[contract_error_udt_enum()],
            &[error_union_def()],
        );
        // Falls back to the numeric value returned by primary decode.
        assert_eq!(result, json!(99));
    }

    #[test]
    fn decode_with_udt_fallback_i32_resolves_via_udt_enum() {
        let decoder = EnumDecoder::new();
        let udt = contract_error_udt_enum(); // code 3 → "InvalidAmount"
        let result = decoder.decode_with_udt_fallback(
            &ScVal::I32(3),
            &enum_def(),
            &[udt],
            &[],
        );
        assert_eq!(result, json!("ContractError::InvalidAmount"));
    }
}
