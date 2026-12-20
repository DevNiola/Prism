use crate::spec::decoder::{decode_contract_spec, ContractStructDef};
use stellar_xdr::curr::{
    Limits, ScSpecEntry, ScSpecTypeDef, ScSpecTypeUdt, ScSpecTypeVec, ScSpecUdtStructFieldV0,
    ScSpecUdtStructV0, WriteXdr,
};

fn leb128_encode(mut value: u64) -> Vec<u8> {
    let mut result = Vec::new();
    loop {
        let mut byte = (value & 0x7f) as u8;
        value >>= 7;
        if value != 0 {
            byte |= 0x80;
        }
        result.push(byte);
        if value == 0 {
            break;
        }
    }
    result
}

fn build_wasm_with_spec_entries(entries: &[ScSpecEntry]) -> Vec<u8> {
    let mut xdr_data = Vec::new();
    for entry in entries {
        let bytes = entry.to_xdr(Limits::none()).unwrap();
        xdr_data.extend_from_slice(&bytes);
    }

    let name = "contractspecv0";
    let mut payload = Vec::new();
    payload.extend_from_slice(&leb128_encode(name.len() as u64));
    payload.extend_from_slice(name.as_bytes());
    payload.extend_from_slice(&xdr_data);

    let mut wasm = vec![0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00];
    wasm.push(0);
    wasm.extend_from_slice(&leb128_encode(payload.len() as u64));
    wasm.extend_from_slice(&payload);
    wasm
}

fn inner_struct_entry() -> ScSpecEntry {
    ScSpecEntry::UdtStructV0(ScSpecUdtStructV0 {
        doc: "".try_into().unwrap(),
        lib: "".try_into().unwrap(),
        name: "Inner".try_into().unwrap(),
        fields: vec![ScSpecUdtStructFieldV0 {
            doc: "".try_into().unwrap(),
            name: "value".try_into().unwrap(),
            type_: ScSpecTypeDef::U32,
        }]
        .try_into()
        .unwrap(),
    })
}

fn middle_struct_entry() -> ScSpecEntry {
    ScSpecEntry::UdtStructV0(ScSpecUdtStructV0 {
        doc: "A struct containing Inner".try_into().unwrap(),
        lib: "".try_into().unwrap(),
        name: "Middle".try_into().unwrap(),
        fields: vec![
            ScSpecUdtStructFieldV0 {
                doc: "".try_into().unwrap(),
                name: "inner".try_into().unwrap(),
                type_: ScSpecTypeDef::Udt(ScSpecTypeUdt {
                    name: "Inner".try_into().unwrap(),
                }),
            },
            ScSpecUdtStructFieldV0 {
                doc: "A label for the struct".try_into().unwrap(),
                name: "label".try_into().unwrap(),
                type_: ScSpecTypeDef::Symbol,
            },
        ]
        .try_into()
        .unwrap(),
    })
}

fn outer_struct_entry() -> ScSpecEntry {
    ScSpecEntry::UdtStructV0(ScSpecUdtStructV0 {
        doc: "Top-level struct with deep nesting".try_into().unwrap(),
        lib: "".try_into().unwrap(),
        name: "Outer".try_into().unwrap(),
        fields: vec![
            ScSpecUdtStructFieldV0 {
                doc: "".try_into().unwrap(),
                name: "middle".try_into().unwrap(),
                type_: ScSpecTypeDef::Udt(ScSpecTypeUdt {
                    name: "Middle".try_into().unwrap(),
                }),
            },
            ScSpecUdtStructFieldV0 {
                doc: "".try_into().unwrap(),
                name: "items".try_into().unwrap(),
                type_: ScSpecTypeDef::Vec(Box::new(ScSpecTypeVec {
                    element_type: Box::new(ScSpecTypeDef::Udt(ScSpecTypeUdt {
                        name: "Inner".try_into().unwrap(),
                    })),
                })),
            },
            ScSpecUdtStructFieldV0 {
                doc: "".try_into().unwrap(),
                name: "id".try_into().unwrap(),
                type_: ScSpecTypeDef::U64,
            },
        ]
        .try_into()
        .unwrap(),
    })
}

fn find_struct<'a>(structs: &'a [ContractStructDef], name: &str) -> Option<&'a ContractStructDef> {
    structs.iter().find(|s| s.name == name)
}

#[test]
fn test_deeply_nested_structs_extracted_correctly() {
    let entries = vec![
        inner_struct_entry(),
        middle_struct_entry(),
        outer_struct_entry(),
    ];
    let wasm = build_wasm_with_spec_entries(&entries);
    let spec = decode_contract_spec(&wasm).unwrap();

    assert_eq!(spec.structs.len(), 3, "should extract all three structs");

    let inner = find_struct(&spec.structs, "Inner").expect("Inner struct should exist");
    assert_eq!(inner.fields.len(), 1);
    assert_eq!(inner.fields[0].name, "value");
    assert_eq!(inner.fields[0].type_name, "U32");
    assert_eq!(inner.doc, None);

    let middle = find_struct(&spec.structs, "Middle").expect("Middle struct should exist");
    assert_eq!(middle.fields.len(), 2);
    assert_eq!(middle.fields[0].name, "inner");
    assert_eq!(middle.fields[0].type_name, "Inner");
    assert_eq!(middle.fields[1].name, "label");
    assert_eq!(middle.fields[1].type_name, "Symbol");
    assert_eq!(middle.doc, Some("A struct containing Inner".to_string()));

    let outer = find_struct(&spec.structs, "Outer").expect("Outer struct should exist");
    assert_eq!(outer.fields.len(), 3);
    assert_eq!(outer.fields[0].name, "middle");
    assert_eq!(outer.fields[0].type_name, "Middle");
    assert_eq!(outer.fields[1].name, "items");
    assert_eq!(outer.fields[1].type_name, "Vec<Inner>");
    assert_eq!(outer.fields[2].name, "id");
    assert_eq!(outer.fields[2].type_name, "U64");
    assert_eq!(
        outer.doc,
        Some("Top-level struct with deep nesting".to_string())
    );
}

#[test]
fn test_nested_struct_type_defs_preserved() {
    let entries = vec![inner_struct_entry(), middle_struct_entry()];
    let wasm = build_wasm_with_spec_entries(&entries);
    let spec = decode_contract_spec(&wasm).unwrap();

    let middle = find_struct(&spec.structs, "Middle").unwrap();

    let inner_field = &middle.fields[0];
    let type_def = inner_field
        .type_def
        .as_ref()
        .expect("field type_def should be present");

    match type_def {
        ScSpecTypeDef::Udt(udt) => {
            let name: String = udt.name.to_string();
            assert_eq!(name, "Inner");
        }
        other => panic!("expected Udt variant, got {other:?}"),
    }

    let label_field = &middle.fields[1];
    let label_def = label_field
        .type_def
        .as_ref()
        .expect("label type_def should be present");
    assert!(matches!(label_def, ScSpecTypeDef::Symbol));
}

#[test]
fn test_vec_of_nested_struct_type_def() {
    let entries = vec![inner_struct_entry(), outer_struct_entry()];
    let wasm = build_wasm_with_spec_entries(&entries);
    let spec = decode_contract_spec(&wasm).unwrap();

    let outer = find_struct(&spec.structs, "Outer").unwrap();
    let items_field = &outer.fields[1];

    assert_eq!(items_field.name, "items");
    assert_eq!(items_field.type_name, "Vec<Inner>");

    let type_def = items_field
        .type_def
        .as_ref()
        .expect("items type_def should be present");

    match type_def {
        ScSpecTypeDef::Vec(vec) => match &*vec.element_type {
            ScSpecTypeDef::Udt(udt) => {
                let name: String = udt.name.to_string();
                assert_eq!(name, "Inner");
            }
            other => panic!("expected Vec element to be Udt, got {other:?}"),
        },
        other => panic!("expected Vec variant, got {other:?}"),
    }
}

#[test]
fn test_three_deep_nesting_chain() {
    let entries = vec![
        inner_struct_entry(),
        middle_struct_entry(),
        outer_struct_entry(),
    ];
    let wasm = build_wasm_with_spec_entries(&entries);
    let spec = decode_contract_spec(&wasm).unwrap();

    let outer = find_struct(&spec.structs, "Outer").unwrap();

    let middle_field = &outer.fields[0];
    assert_eq!(middle_field.name, "middle");
    assert_eq!(middle_field.type_name, "Middle");

    let middle_type = middle_field
        .type_def
        .as_ref()
        .expect("middle type_def should be present");
    match middle_type {
        ScSpecTypeDef::Udt(udt) => {
            let name: String = udt.name.to_string();
            assert_eq!(name, "Middle");
        }
        other => panic!("expected Udt for middle field, got {other:?}"),
    }

    let items_field = &outer.fields[1];
    assert_eq!(items_field.type_name, "Vec<Inner>");

    let id_field = &outer.fields[2];
    assert_eq!(id_field.type_name, "U64");
}

#[test]
fn test_struct_with_no_nesting() {
    let entries = vec![inner_struct_entry()];
    let wasm = build_wasm_with_spec_entries(&entries);
    let spec = decode_contract_spec(&wasm).unwrap();

    assert_eq!(spec.structs.len(), 1);
    let inner = &spec.structs[0];
    assert_eq!(inner.name, "Inner");
    assert_eq!(inner.fields.len(), 1);
    assert_eq!(inner.fields[0].name, "value");
    assert_eq!(inner.fields[0].type_name, "U32");
}

// ── Generic type resolver integration tests (Issue #61) ──────────────────

#[test]
fn test_vec_of_u32_resolves_generic() {
    use crate::spec::type_resolver::TypeResolver;
    use stellar_xdr::curr::{ScSpecTypeDef, ScSpecTypeVec};

    let vec_t = ScSpecTypeDef::Vec(Box::new(ScSpecTypeVec {
        element_type: Box::new(ScSpecTypeDef::U32),
    }));
    assert_eq!(TypeResolver::resolve(&vec_t).unwrap(), "Vec<u32>");
}

#[test]
fn test_map_symbol_to_u64_resolves_generic() {
    use crate::spec::type_resolver::TypeResolver;
    use stellar_xdr::curr::{ScSpecTypeDef, ScSpecTypeMap};

    let map_t = ScSpecTypeDef::Map(Box::new(ScSpecTypeMap {
        key_type: Box::new(ScSpecTypeDef::Symbol),
        value_type: Box::new(ScSpecTypeDef::U64),
    }));
    assert_eq!(TypeResolver::resolve(&map_t).unwrap(), "Map<Symbol, u64>");
}

#[test]
fn test_map_symbol_to_inner_udt_resolves_name() {
    use crate::spec::type_resolver::TypeResolver;
    use stellar_xdr::curr::{ScSpecTypeDef, ScSpecTypeMap, ScSpecTypeUdt};

    let map_t = ScSpecTypeDef::Map(Box::new(ScSpecTypeMap {
        key_type: Box::new(ScSpecTypeDef::Symbol),
        value_type: Box::new(ScSpecTypeDef::Udt(Box::new(ScSpecTypeUdt {
            name: "Inner".try_into().unwrap(),
        }))),
    }));
    assert_eq!(TypeResolver::resolve(&map_t).unwrap(), "Map<Symbol, Inner>");
}

#[test]
fn test_context_resolves_map_k_v_to_concrete_types() {
    use crate::spec::type_resolver::{GenericContext, TypeResolver};
    use stellar_xdr::curr::{ScSpecTypeDef, ScSpecTypeMap, ScSpecTypeUdt};

    let mut ctx = GenericContext::new();
    ctx.bind("K", ScSpecTypeDef::Address);
    ctx.bind("V", ScSpecTypeDef::U128);

    let map_t = ScSpecTypeDef::Map(Box::new(ScSpecTypeMap {
        key_type: Box::new(ScSpecTypeDef::Udt(Box::new(ScSpecTypeUdt {
            name: "K".try_into().unwrap(),
        }))),
        value_type: Box::new(ScSpecTypeDef::Udt(Box::new(ScSpecTypeUdt {
            name: "V".try_into().unwrap(),
        }))),
    }));

    assert_eq!(
        TypeResolver::resolve_with_context(&map_t, &ctx).unwrap(),
        "Map<Address, u128>"
    );
}

#[test]
fn test_context_resolves_vec_t_to_concrete_element_type() {
    use crate::spec::type_resolver::{GenericContext, TypeResolver};
    use stellar_xdr::curr::{ScSpecTypeDef, ScSpecTypeUdt, ScSpecTypeVec};

    let mut ctx = GenericContext::new();
    ctx.bind("T", ScSpecTypeDef::Bytes);

    let vec_t = ScSpecTypeDef::Vec(Box::new(ScSpecTypeVec {
        element_type: Box::new(ScSpecTypeDef::Udt(Box::new(ScSpecTypeUdt {
            name: "T".try_into().unwrap(),
        }))),
    }));

    assert_eq!(
        TypeResolver::resolve_with_context(&vec_t, &ctx).unwrap(),
        "Vec<Bytes>"
    );
}

#[test]
fn test_context_resolves_custom_generic_udt_field() {
    // Simulate resolving the `items` field of Outer (Vec<Inner>) but
    // treating Inner as a generic parameter T bound to the struct spec.
    use crate::spec::type_resolver::{GenericContext, TypeResolver};
    use stellar_xdr::curr::{ScSpecTypeDef, ScSpecTypeUdt, ScSpecTypeVec};

    let mut ctx = GenericContext::new();
    // The field is Vec<T> and T is bound to Inner (a user-defined struct)
    ctx.bind(
        "T",
        ScSpecTypeDef::Udt(Box::new(ScSpecTypeUdt {
            name: "Inner".try_into().unwrap(),
        })),
    );

    let vec_t = ScSpecTypeDef::Vec(Box::new(ScSpecTypeVec {
        element_type: Box::new(ScSpecTypeDef::Udt(Box::new(ScSpecTypeUdt {
            name: "T".try_into().unwrap(),
        }))),
    }));

    // T → Inner (a UDT with no further substitution in context)
    assert_eq!(
        TypeResolver::resolve_with_context(&vec_t, &ctx).unwrap(),
        "Vec<Inner>"
    );
}

#[test]
fn test_nested_generic_map_inside_vec_with_context() {
    // Vec<Map<K, V>> where K = Symbol, V = u32  →  Vec<Map<Symbol, u32>>
    use crate::spec::type_resolver::{GenericContext, TypeResolver};
    use stellar_xdr::curr::{ScSpecTypeDef, ScSpecTypeMap, ScSpecTypeUdt, ScSpecTypeVec};

    let mut ctx = GenericContext::new();
    ctx.bind("K", ScSpecTypeDef::Symbol);
    ctx.bind("V", ScSpecTypeDef::U32);

    let map_t = ScSpecTypeDef::Map(Box::new(ScSpecTypeMap {
        key_type: Box::new(ScSpecTypeDef::Udt(Box::new(ScSpecTypeUdt {
            name: "K".try_into().unwrap(),
        }))),
        value_type: Box::new(ScSpecTypeDef::Udt(Box::new(ScSpecTypeUdt {
            name: "V".try_into().unwrap(),
        }))),
    }));
    let vec_t = ScSpecTypeDef::Vec(Box::new(ScSpecTypeVec {
        element_type: Box::new(map_t),
    }));

    assert_eq!(
        TypeResolver::resolve_with_context(&vec_t, &ctx).unwrap(),
        "Vec<Map<Symbol, u32>>"
    );
}

#[test]
fn test_context_from_wasm_spec_outer_struct_items_field() {
    // Build a wasm spec containing Outer{ items: Vec<Inner> } and verify
    // the type_name is correctly resolved using TypeResolver.
    use crate::spec::decoder::decode_contract_spec;
    use crate::spec::type_resolver::TypeResolver;

    let entries = vec![inner_struct_entry(), outer_struct_entry()];
    let wasm = build_wasm_with_spec_entries(&entries);
    let spec = decode_contract_spec(&wasm).unwrap();

    let outer = spec
        .structs
        .iter()
        .find(|s| s.name == "Outer")
        .expect("Outer struct");

    let items_field = outer.fields.iter().find(|f| f.name == "items").expect("items field");
    // The type_def for Vec<Inner> — resolve it to verify TypeResolver handles it.
    if let Some(type_def) = &items_field.type_def {
        let resolved = TypeResolver::resolve(type_def).unwrap();
        assert_eq!(resolved, "Vec<Inner>");
    } else {
        // type_def may be stored inline in type_name — just check the name.
        assert_eq!(items_field.type_name, "Vec<Inner>");
    }
}

// ── UDT error resolution fixture tests (Issue #754) ──────────────────────
//
// These tests build minimal WASM blobs with real `contractspecv0` custom
// sections that contain UDT enum / union entries (the soroban-sdk style)
// and verify end-to-end that:
//
//  1. `decode_contract_spec` populates `spec.enums` and `spec.unions`.
//  2. `resolve_error_code_from_udt` returns the right name or `None`.
//  3. The fallback path never panics.
//  4. Roundtrip serialisation preserves UDT entries.

fn udt_enum_entry_fixture(name: &str, cases: &[(&str, u32, &str)]) -> ScSpecEntry {
    use stellar_xdr::curr::{ScSpecUdtEnumCaseV0, ScSpecUdtEnumV0};
    let sc_cases: Vec<ScSpecUdtEnumCaseV0> = cases
        .iter()
        .map(|(n, v, doc)| ScSpecUdtEnumCaseV0 {
            doc: (*doc).try_into().unwrap(),
            name: (*n).try_into().unwrap(),
            value: *v,
        })
        .collect();
    ScSpecEntry::UdtEnumV0(ScSpecUdtEnumV0 {
        doc: "".try_into().unwrap(),
        lib: "".try_into().unwrap(),
        name: name.try_into().unwrap(),
        cases: sc_cases.try_into().unwrap(),
    })
}

fn udt_void_union_entry_fixture(name: &str, case_names: &[&str]) -> ScSpecEntry {
    use stellar_xdr::curr::{
        ScSpecUdtUnionCaseVoidV0, ScSpecUdtUnionCaseV0, ScSpecUdtUnionV0,
    };
    let cases: Vec<ScSpecUdtUnionCaseV0> = case_names
        .iter()
        .map(|n| {
            ScSpecUdtUnionCaseV0::VoidV0(ScSpecUdtUnionCaseVoidV0 {
                doc: "".try_into().unwrap(),
                name: (*n).try_into().unwrap(),
            })
        })
        .collect();
    ScSpecEntry::UdtUnionV0(ScSpecUdtUnionV0 {
        doc: "".try_into().unwrap(),
        lib: "".try_into().unwrap(),
        name: name.try_into().unwrap(),
        cases: cases.try_into().unwrap(),
    })
}

#[test]
fn udt_enum_error_codes_land_in_spec_enums() {
    let entry = udt_enum_entry_fixture(
        "ContractError",
        &[
            ("NotFound", 1, "Resource not found"),
            ("Unauthorized", 2, ""),
            ("InvalidAmount", 3, ""),
        ],
    );
    let wasm = build_wasm_with_spec_entries(&[entry]);
    let spec = decode_contract_spec(&wasm).expect("spec must decode");

    // UDT enums go into spec.enums, not spec.errors.
    assert_eq!(spec.enums.len(), 1);
    assert_eq!(spec.enums[0].name, "ContractError");
    assert_eq!(spec.enums[0].cases.len(), 3);
    // spec.errors is populated only from UdtErrorEnumV0 entries.
    assert!(spec.errors.is_empty());
}

#[test]
fn resolve_udt_enum_error_codes_by_discriminant() {
    use crate::spec::decoder::{resolve_error_code_from_udt, UdtKind};

    let entry = udt_enum_entry_fixture(
        "TokenError",
        &[
            ("BalanceTooLow", 10, "Not enough balance"),
            ("Frozen", 20, ""),
        ],
    );
    let wasm = build_wasm_with_spec_entries(&[entry]);
    let spec = decode_contract_spec(&wasm).unwrap();

    let res10 = resolve_error_code_from_udt(&spec, 10).expect("code 10 must resolve");
    assert_eq!(res10.name, "TokenError::BalanceTooLow");
    assert_eq!(res10.doc.as_deref(), Some("Not enough balance"));
    assert_eq!(res10.kind, UdtKind::Enum);

    let res20 = resolve_error_code_from_udt(&spec, 20).expect("code 20 must resolve");
    assert_eq!(res20.name, "TokenError::Frozen");
    assert_eq!(res20.kind, UdtKind::Enum);
}

#[test]
fn resolve_udt_enum_unknown_code_returns_none() {
    use crate::spec::decoder::resolve_error_code_from_udt;

    let entry = udt_enum_entry_fixture("MyError", &[("One", 1, "")]);
    let wasm = build_wasm_with_spec_entries(&[entry]);
    let spec = decode_contract_spec(&wasm).unwrap();
    assert!(resolve_error_code_from_udt(&spec, 99).is_none());
}

#[test]
fn resolve_udt_returns_none_for_empty_spec() {
    use crate::spec::decoder::{resolve_error_code_from_udt, ContractSpec};
    use crate::spec::metadata::ContractMetadata;

    let empty = ContractSpec {
        errors: Vec::new(),
        functions: Vec::new(),
        structs: Vec::new(),
        enums: Vec::new(),
        unions: Vec::new(),
        name: None,
        version: None,
        metadata: ContractMetadata::default(),
    };
    for code in [0u32, 1, u32::MAX] {
        assert!(
            resolve_error_code_from_udt(&empty, code).is_none(),
            "empty spec must not panic for code {code}"
        );
    }
}

#[test]
fn udt_void_union_lands_in_spec_unions() {
    let entry = udt_void_union_entry_fixture("ErrorKind", &["Ok", "Overflow", "DivByZero"]);
    let wasm = build_wasm_with_spec_entries(&[entry]);
    let spec = decode_contract_spec(&wasm).unwrap();

    assert_eq!(spec.unions.len(), 1);
    assert_eq!(spec.unions[0].name, "ErrorKind");
    assert_eq!(spec.unions[0].cases.len(), 3);
}

#[test]
fn resolve_udt_union_error_codes_by_index() {
    use crate::spec::decoder::{resolve_error_code_from_udt, UdtKind};

    let entry = udt_void_union_entry_fixture("ErrorKind", &["Ok", "Overflow", "DivByZero"]);
    let wasm = build_wasm_with_spec_entries(&[entry]);
    let spec = decode_contract_spec(&wasm).unwrap();

    let res0 = resolve_error_code_from_udt(&spec, 0).expect("index 0 must resolve");
    assert_eq!(res0.name, "ErrorKind::Ok");
    assert_eq!(res0.kind, UdtKind::UnionVariant);

    let res1 = resolve_error_code_from_udt(&spec, 1).expect("index 1 must resolve");
    assert_eq!(res1.name, "ErrorKind::Overflow");

    let res2 = resolve_error_code_from_udt(&spec, 2).expect("index 2 must resolve");
    assert_eq!(res2.name, "ErrorKind::DivByZero");
}

#[test]
fn resolve_udt_union_out_of_range_index_returns_none() {
    use crate::spec::decoder::resolve_error_code_from_udt;

    let entry = udt_void_union_entry_fixture("ErrorKind", &["A", "B"]);
    let wasm = build_wasm_with_spec_entries(&[entry]);
    let spec = decode_contract_spec(&wasm).unwrap();
    assert!(resolve_error_code_from_udt(&spec, 99).is_none());
}

#[test]
fn standard_error_enum_takes_priority_over_udt_enum() {
    use crate::spec::decoder::{resolve_error_code, resolve_error_code_from_udt};
    use stellar_xdr::curr::{ScSpecUdtErrorEnumCaseV0, ScSpecUdtErrorEnumV0};

    let error_enum_entry = ScSpecEntry::UdtErrorEnumV0(ScSpecUdtErrorEnumV0 {
        doc: "".try_into().unwrap(),
        lib: "".try_into().unwrap(),
        name: "OfficialError".try_into().unwrap(),
        cases: vec![ScSpecUdtErrorEnumCaseV0 {
            doc: "official".try_into().unwrap(),
            name: "OfficialCase".try_into().unwrap(),
            value: 1,
        }]
        .try_into()
        .unwrap(),
    });
    let udt_entry = udt_enum_entry_fixture("ShadowError", &[("ShadowCase", 1, "")]);
    let wasm = build_wasm_with_spec_entries(&[error_enum_entry, udt_entry]);
    let spec = decode_contract_spec(&wasm).unwrap();

    // Standard (UdtErrorEnumV0) path wins via resolve_error_code.
    let entry = resolve_error_code(&spec, 1).expect("standard path must find code 1");
    assert_eq!(entry.name, "OfficialError::OfficialCase");

    // UDT path still resolves but is secondary.
    let udt_res = resolve_error_code_from_udt(&spec, 1).expect("udt path also resolves");
    assert_eq!(udt_res.name, "ShadowError::ShadowCase");
}

#[test]
fn udt_enum_roundtrips_through_serde_json() {
    let entry = udt_enum_entry_fixture(
        "Status",
        &[("Active", 0, "Active status"), ("Paused", 1, "")],
    );
    let wasm = build_wasm_with_spec_entries(&[entry]);
    let spec = decode_contract_spec(&wasm).unwrap();

    let json = serde_json::to_string(&spec).expect("spec serialises");
    let restored: crate::spec::decoder::ContractSpec =
        serde_json::from_str(&json).expect("spec deserialises");

    assert_eq!(restored.enums.len(), 1);
    assert_eq!(restored.enums[0].name, "Status");
    assert_eq!(restored.enums[0].cases[0].name, "Active");
    assert_eq!(restored.enums[0].cases[0].doc.as_deref(), Some("Active status"));
    assert_eq!(restored.enums[0].cases[1].name, "Paused");
}

#[test]
fn udt_union_roundtrips_through_serde_json() {
    let entry = udt_void_union_entry_fixture("MyUnion", &["VariantA", "VariantB", "VariantC"]);
    let wasm = build_wasm_with_spec_entries(&[entry]);
    let spec = decode_contract_spec(&wasm).unwrap();

    let json = serde_json::to_string(&spec).expect("spec serialises");
    let restored: crate::spec::decoder::ContractSpec =
        serde_json::from_str(&json).expect("spec deserialises");

    assert_eq!(restored.unions.len(), 1);
    assert_eq!(restored.unions[0].name, "MyUnion");
    assert_eq!(restored.unions[0].cases.len(), 3);
    assert_eq!(restored.unions[0].cases[2].name, "VariantC");
}

#[test]
fn udt_enum_resolve_after_bincode_roundtrip() {
    use crate::spec::decoder::resolve_error_code_from_udt;

    let entry = udt_enum_entry_fixture(
        "VaultError",
        &[("Locked", 7, "Vault is locked"), ("Empty", 8, "")],
    );
    let wasm = build_wasm_with_spec_entries(&[entry]);
    let spec = decode_contract_spec(&wasm).unwrap();

    let bytes = bincode::serialize(&spec).expect("bincode serialize");
    let restored: crate::spec::decoder::ContractSpec =
        bincode::deserialize(&bytes).expect("bincode deserialize");

    let res = resolve_error_code_from_udt(&restored, 7)
        .expect("code 7 must resolve after roundtrip");
    assert_eq!(res.name, "VaultError::Locked");
    assert_eq!(res.doc.as_deref(), Some("Vault is locked"));
}

#[test]
fn udt_union_resolve_after_bincode_roundtrip() {
    use crate::spec::decoder::{resolve_error_code_from_udt, UdtKind};

    let entry = udt_void_union_entry_fixture("TxError", &["Success", "Reverted", "OutOfGas"]);
    let wasm = build_wasm_with_spec_entries(&[entry]);
    let spec = decode_contract_spec(&wasm).unwrap();

    let bytes = bincode::serialize(&spec).expect("bincode serialize");
    let restored: crate::spec::decoder::ContractSpec =
        bincode::deserialize(&bytes).expect("bincode deserialize");

    let res = resolve_error_code_from_udt(&restored, 2)
        .expect("index 2 must resolve after roundtrip");
    assert_eq!(res.name, "TxError::OutOfGas");
    assert_eq!(res.kind, UdtKind::UnionVariant);
}
