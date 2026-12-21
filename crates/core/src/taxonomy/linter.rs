use crate::error::{GratError, GratResult};
use crate::taxonomy::schema::{ErrorCategory, TaxonomyEntry, TaxonomySchema};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::Path;

const MIN_DESCRIPTION_LEN: usize = 15;

// ---------------------------------------------------------------------------
// Machine-readable diagnostic types
// ---------------------------------------------------------------------------

/// Severity of a lint diagnostic (distinct from taxonomy entry severity).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DiagnosticLevel {
    Error,
    Warning,
}

/// A single lint finding, suitable for JSON output consumed by CI.
#[derive(Debug, Clone, Serialize)]
pub struct LintDiagnostic {
    /// Source file where the problem was detected.
    pub file: String,
    /// 1-based line number, if known.
    pub line: usize,
    /// Machine-stable error code, e.g. `"E001"`.
    pub code: &'static str,
    /// Whether this finding is fatal (`error`) or advisory (`warning`).
    pub level: DiagnosticLevel,
    /// Human-readable description of the finding.
    pub message: String,
}

/// The aggregated output of a linting run.
#[derive(Debug, Clone, Serialize)]
pub struct LintReport {
    /// All findings collected across every file.
    pub diagnostics: Vec<LintDiagnostic>,
    /// `true` when no error-level diagnostics were produced.
    pub passed: bool,
}

impl LintReport {
    fn new() -> Self {
        Self {
            diagnostics: Vec::new(),
            passed: true,
        }
    }

    fn push(&mut self, d: LintDiagnostic) {
        if d.level == DiagnosticLevel::Error {
            self.passed = false;
        }
        self.diagnostics.push(d);
    }

    fn error(
        &mut self,
        file: impl Into<String>,
        line: usize,
        code: &'static str,
        message: impl Into<String>,
    ) {
        self.push(LintDiagnostic {
            file: file.into(),
            line,
            code,
            level: DiagnosticLevel::Error,
            message: message.into(),
        });
    }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/// Return the 1-based line number of `field_name` within the entry that
/// contains `id = "<entry_id>"`.  Falls back to the entry's own line, then 1.
fn get_line_number(toml_content: &str, entry_id: &str, field_name: Option<&str>) -> Option<usize> {
    let mut entry_line_idx = None;
    let lines: Vec<&str> = toml_content.lines().collect();
    for (idx, line) in lines.iter().enumerate() {
        let cleaned = line.replace(' ', "").replace('\'', "\"");
        if cleaned.contains(&format!("id=\"{}\"", entry_id)) {
            entry_line_idx = Some(idx);
            break;
        }
    }

    let entry_idx = entry_line_idx?;

    if let Some(field) = field_name {
        for idx in entry_idx..lines.len() {
            if idx > entry_idx
                && (lines[idx].trim().starts_with("[[errors]]")
                    || lines[idx].trim().starts_with("[metadata]")
                    || lines[idx].trim().starts_with("[category]"))
            {
                break;
            }
            let cleaned = lines[idx].replace(' ', "");
            if cleaned.starts_with(&format!("{}=", field)) {
                return Some(idx + 1);
            }
            // For nested descriptions (causes or fixes)
            if field == "description" && lines[idx].trim().starts_with("description =") {
                return Some(idx + 1);
            }
        }
    }

    Some(entry_idx + 1)
}

// ---------------------------------------------------------------------------
// Validation helpers that append to a LintReport
// ---------------------------------------------------------------------------

fn check_category_description(
    content: &str,
    file_name: &str,
    description: &str,
    report: &mut LintReport,
) {
    if description.trim().len() < MIN_DESCRIPTION_LEN {
        let line_num = content
            .lines()
            .position(|l| l.trim().starts_with("description ="))
            .map(|idx| idx + 1)
            .unwrap_or(1);
        report.error(
            file_name,
            line_num,
            "E001",
            format!(
                "category description is too short (must be at least {} characters)",
                MIN_DESCRIPTION_LEN
            ),
        );
    }
}

fn check_entry(
    content: &str,
    file_name: &str,
    entry: &TaxonomyEntry,
    report: &mut LintReport,
) {
    let entry_id = &entry.id;

    // id must be non-empty
    if entry.id.trim().is_empty() {
        let line_num = get_line_number(content, entry_id, None).unwrap_or(1);
        report.error(file_name, line_num, "E002", "entry id is empty");
    }

    // name must be non-empty
    if entry.name.trim().is_empty() {
        let line_num = get_line_number(content, entry_id, Some("name")).unwrap_or(1);
        report.error(
            file_name,
            line_num,
            "E003",
            format!("name is empty for entry '{entry_id}'"),
        );
    }

    // summary must meet length requirement
    if entry.summary.trim().len() < MIN_DESCRIPTION_LEN {
        let line_num = get_line_number(content, entry_id, Some("summary")).unwrap_or(1);
        report.error(
            file_name,
            line_num,
            "E004",
            format!(
                "summary for entry '{entry_id}' is too short (must be at least {} characters)",
                MIN_DESCRIPTION_LEN
            ),
        );
    }

    // detailed_explanation must meet length requirement
    if entry.detailed_explanation.trim().len() < MIN_DESCRIPTION_LEN {
        let line_num =
            get_line_number(content, entry_id, Some("detailed_explanation")).unwrap_or(1);
        report.error(
            file_name,
            line_num,
            "E005",
            format!(
                "detailed_explanation for entry '{entry_id}' is too short (must be at least {} characters)",
                MIN_DESCRIPTION_LEN
            ),
        );
    }

    // NOTE: severity is now an enum — invalid values are rejected at TOML
    // parse time (serde returns an error), so no runtime string check is needed.

    // since_protocol > 0 when present
    if let Some(sp) = entry.since_protocol {
        if sp == 0 {
            let line_num =
                get_line_number(content, entry_id, Some("since_protocol")).unwrap_or(1);
            report.error(
                file_name,
                line_num,
                "E006",
                format!("since_protocol must be > 0 for entry '{entry_id}'"),
            );
        }
    }

    // deprecated_protocol >= since_protocol
    if let (Some(dp), Some(sp)) = (entry.deprecated_protocol, entry.since_protocol) {
        if dp < sp {
            let line_num =
                get_line_number(content, entry_id, Some("deprecated_protocol")).unwrap_or(1);
            report.error(
                file_name,
                line_num,
                "E007",
                format!(
                    "deprecated_protocol ({dp}) must be >= since_protocol ({sp}) for entry '{entry_id}'"
                ),
            );
        }
    }

    // documentation_url must parse as a URL when present
    if let Some(ref doc_url) = entry.documentation_url {
        if url::Url::parse(doc_url).is_err() {
            let line_num =
                get_line_number(content, entry_id, Some("documentation_url")).unwrap_or(1);
            report.error(
                file_name,
                line_num,
                "E008",
                format!("documentation_url '{doc_url}' is not a valid URL for entry '{entry_id}'"),
            );
        }
    }

    // common_causes: description length
    for cause in &entry.common_causes {
        if cause.description.trim().len() < MIN_DESCRIPTION_LEN {
            let line_num =
                get_line_number(content, entry_id, Some("description")).unwrap_or(1);
            report.error(
                file_name,
                line_num,
                "E009",
                format!(
                    "common cause description is too short (must be at least {} characters) in entry '{entry_id}'",
                    MIN_DESCRIPTION_LEN
                ),
            );
        }
    }

    // suggested_fixes: structure and content
    for fix in &entry.suggested_fixes {
        // description (summary) must meet length requirement
        if fix.description.trim().len() < MIN_DESCRIPTION_LEN {
            let line_num =
                get_line_number(content, entry_id, Some("description")).unwrap_or(1);
            report.error(
                file_name,
                line_num,
                "E010",
                format!(
                    "suggested fix description is too short (must be at least {} characters) in entry '{entry_id}'",
                    MIN_DESCRIPTION_LEN
                ),
            );
        }

        // steps: each step must be non-empty
        for (i, step) in fix.steps.iter().enumerate() {
            if step.trim().is_empty() {
                let line_num =
                    get_line_number(content, entry_id, Some("steps")).unwrap_or(1);
                report.error(
                    file_name,
                    line_num,
                    "E011",
                    format!(
                        "suggested fix step[{i}] is empty in entry '{entry_id}'"
                    ),
                );
            }
        }

        // links: label and url must both be non-empty, url must be valid
        for (i, link) in fix.links.iter().enumerate() {
            if link.label.trim().is_empty() {
                let line_num =
                    get_line_number(content, entry_id, Some("links")).unwrap_or(1);
                report.error(
                    file_name,
                    line_num,
                    "E012",
                    format!(
                        "suggested fix links[{i}].label is empty in entry '{entry_id}'"
                    ),
                );
            }
            if link.url.trim().is_empty() {
                let line_num =
                    get_line_number(content, entry_id, Some("links")).unwrap_or(1);
                report.error(
                    file_name,
                    line_num,
                    "E013",
                    format!(
                        "suggested fix links[{i}].url is empty in entry '{entry_id}'"
                    ),
                );
            } else if url::Url::parse(&link.url).is_err() {
                let line_num =
                    get_line_number(content, entry_id, Some("links")).unwrap_or(1);
                report.error(
                    file_name,
                    line_num,
                    "E014",
                    format!(
                        "suggested fix links[{i}].url '{}' is not a valid URL in entry '{entry_id}'",
                        link.url
                    ),
                );
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/// Lint all `*.toml` taxonomy files in `dir` and return a [`LintReport`].
///
/// Unlike the panic-based `lint_dir`, this function never panics: all findings
/// are collected into the report and the caller decides how to handle them.
/// TOML parse errors (unknown fields, type errors) are still fatal because
/// they prevent the file from being read at all.
pub fn lint_dir_report(dir: &Path) -> GratResult<LintReport> {
    let mut report = LintReport::new();

    // 1. Gather all *.toml files
    let mut toml_files: Vec<std::path::PathBuf> = Vec::new();
    let dir_reader = std::fs::read_dir(dir)
        .map_err(|e| GratError::TaxonomyError(format!("Cannot read taxonomy dir: {e}")))?;

    for entry in dir_reader {
        let entry = entry.map_err(|e| GratError::TaxonomyError(e.to_string()))?;
        let path = entry.path();
        if path.extension().is_some_and(|ext| ext == "toml") {
            toml_files.push(path);
        }
    }

    // All successfully-parsed entries, with their source file name and content.
    let mut all_entries: Vec<(String, String, TaxonomyEntry)> = Vec::new();

    // 2. Parse every file and run per-entry checks
    for path in &toml_files {
        let file_name = path
            .file_name()
            .and_then(std::ffi::OsStr::to_str)
            .unwrap_or("unknown")
            .to_string();

        let content = std::fs::read_to_string(path)
            .map_err(|e| GratError::TaxonomyError(format!("Cannot read file {file_name}: {e}")))?;

        let schema: TaxonomySchema = match toml::from_str(&content) {
            Ok(s) => s,
            Err(e) => {
                let span = e.span();
                let (line, _col) = if let Some(span) = span {
                    let mut line = 1usize;
                    let mut col = 1usize;
                    for &ch in content.as_bytes().iter().take(span.start) {
                        if ch == b'\n' {
                            line += 1;
                            col = 1;
                        } else {
                            col += 1;
                        }
                    }
                    (line, col)
                } else {
                    (1, 1)
                };
                // Parse errors are reported as errors and processing of this
                // file stops; other files continue.
                report.error(
                    &file_name,
                    line,
                    "E000",
                    format!("TOML parse error: {e}"),
                );
                continue;
            }
        };

        check_category_description(&content, &file_name, &schema.category.description, &mut report);

        for entry in schema.errors {
            check_entry(&content, &file_name, &entry, &mut report);
            all_entries.push((file_name.clone(), content.clone(), entry));
        }
    }

    // 3. Cross-entry checks

    // Duplicate (category, code) pairs
    let mut seen: HashMap<(ErrorCategory, u32), (String, String)> = HashMap::new();
    for (file_name, content, entry) in &all_entries {
        let key = (entry.category.clone(), entry.code);
        if let Some((prev_file, prev_id)) = seen.get(&key) {
            let line_num = get_line_number(content, &entry.id, Some("code")).unwrap_or(1);
            report.error(
                file_name,
                line_num,
                "E015",
                format!(
                    "duplicate (category, code) pair ({}, {}) already defined by entry '{}' in {}",
                    entry.category, entry.code, prev_id, prev_file
                ),
            );
        } else {
            seen.insert(key, (file_name.clone(), entry.id.clone()));
        }
    }

    // related_errors must reference existing ids
    let all_ids: HashSet<&str> = all_entries.iter().map(|(_, _, e)| e.id.as_str()).collect();
    for (file_name, content, entry) in &all_entries {
        for rel in &entry.related_errors {
            if !all_ids.contains(rel.as_str()) {
                let line_num =
                    get_line_number(content, &entry.id, Some("related_errors")).unwrap_or(1);
                report.error(
                    file_name,
                    line_num,
                    "E016",
                    format!(
                        "related_errors references '{}' which does not exist in any loaded file",
                        rel
                    ),
                );
            }
        }
    }

    Ok(report)
}

/// Lint all `*.toml` taxonomy files in `dir`.
///
/// This is the strict build-time entry point: it panics immediately on the
/// first error so that `build.rs` and unit tests get a clear failure signal.
/// For CI use prefer [`lint_dir_report`] which collects all findings.
pub fn lint_dir(dir: &Path) -> GratResult<()> {
    let report = lint_dir_report(dir)?;
    if !report.passed {
        // Surface the first error as a panic message that matches existing test
        // expectations (tests use `should_panic(expected = "...")`).
        let first = &report.diagnostics[0];
        panic!(
            "Taxonomy validation error in {} at line {}: {}",
            first.file, first.line, first.message
        );
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::taxonomy::schema::{CategoryMeta, ErrorCategory, Severity, TaxonomyEntry, TaxonomySchema};

    fn valid_entry(id: &str, category: ErrorCategory, code: u32) -> TaxonomyEntry {
        TaxonomyEntry {
            id: id.to_string(),
            category,
            code,
            name: format!("TestName{code}"),
            severity: Severity::Error,
            since_protocol: Some(20),
            deprecated_protocol: None,
            summary: "Test summary is long enough.".to_string(),
            detailed_explanation: "Test detailed explanation is also long enough.".to_string(),
            common_causes: vec![],
            suggested_fixes: vec![],
            related_errors: vec![],
            source_file: None,
            source_line: None,
            documentation_url: None,
        }
    }

    fn write_taxonomy_file(
        dir: &std::path::Path,
        name: &str,
        entries: Vec<TaxonomyEntry>,
    ) -> std::path::PathBuf {
        let schema = TaxonomySchema {
            category: CategoryMeta {
                name: "Test".to_string(),
                description: "Test data (must be long enough)".to_string(),
                source_module: "test".to_string(),
            },
            errors: entries,
        };
        let toml_str = toml::to_string(&schema).expect("serialize schema");
        let path = dir.join(name);
        std::fs::write(&path, toml_str).expect("write taxonomy file");
        path
    }

    #[test]
    fn valid_entry_passes() {
        let dir = tempfile::tempdir().expect("temp dir");
        write_taxonomy_file(
            dir.path(),
            "test.toml",
            vec![
                valid_entry("test.entry.1", ErrorCategory::Budget, 1),
                valid_entry("test.entry.2", ErrorCategory::Storage, 2),
            ],
        );

        let result = lint_dir(dir.path());
        assert!(result.is_ok());
    }

    #[test]
    #[should_panic(expected = "Taxonomy TOML parse error")]
    fn unknown_field_fails() {
        let dir = tempfile::tempdir().expect("temp dir");
        let toml_str = r#"
[category]
name = "Test"
description = "Test data (must be long enough)"
source_module = "test"

[[errors]]
id = "test.err"
category = "budget"
code = 1
name = "TestErr"
severity = "Error"
summary = "Test summary is long enough."
detailed_explanation = "Test detailed explanation is also long enough."
unknown_field = "oops"
"#;
        std::fs::write(dir.path().join("test.toml"), toml_str).expect("write");
        let _ = lint_dir(dir.path());
    }

    #[test]
    #[should_panic(expected = "duplicate (category, code) pair")]
    fn duplicate_category_code_fails() {
        let dir = tempfile::tempdir().expect("temp dir");
        write_taxonomy_file(
            dir.path(),
            "test.toml",
            vec![
                valid_entry("test.dup.a", ErrorCategory::Budget, 1),
                valid_entry("test.dup.b", ErrorCategory::Budget, 1),
            ],
        );

        let _ = lint_dir(dir.path());
    }

    #[test]
    #[should_panic(expected = "documentation_url")]
    fn malformed_documentation_url_fails() {
        let dir = tempfile::tempdir().expect("temp dir");
        let mut entry = valid_entry("test.bad.url", ErrorCategory::Budget, 42);
        entry.documentation_url = Some("not a url".to_string());
        write_taxonomy_file(dir.path(), "test.toml", vec![entry]);

        let _ = lint_dir(dir.path());
    }

    #[test]
    fn valid_documentation_url_passes() {
        let dir = tempfile::tempdir().expect("temp dir");
        let mut entry = valid_entry("test.good.url", ErrorCategory::Budget, 43);
        entry.documentation_url = Some("https://example.com/docs".to_string());
        write_taxonomy_file(dir.path(), "test.toml", vec![entry]);

        let result = lint_dir(dir.path());
        assert!(result.is_ok());
    }

    #[test]
    #[should_panic(expected = "TOML parse error")]
    fn bad_severity_fails() {
        // With severity as an enum, an invalid value is rejected at parse time.
        let dir = tempfile::tempdir().expect("temp dir");
        let toml_str = r#"
[category]
name = "Test"
description = "Test data (must be long enough)"
source_module = "test"

[[errors]]
id = "test.bad.severity"
category = "budget"
code = 44
name = "BadSevEntry"
severity = "BadSeverity"
summary = "Test summary is long enough."
detailed_explanation = "Test detailed explanation is also long enough."
"#;
        std::fs::write(dir.path().join("test.toml"), toml_str).expect("write");
        let _ = lint_dir(dir.path());
    }

    #[test]
    #[should_panic(expected = "since_protocol must be > 0")]
    fn since_protocol_zero_fails() {
        let dir = tempfile::tempdir().expect("temp dir");
        let mut entry = valid_entry("test.bad.sp", ErrorCategory::Budget, 45);
        entry.since_protocol = Some(0);
        write_taxonomy_file(dir.path(), "test.toml", vec![entry]);

        let _ = lint_dir(dir.path());
    }

    #[test]
    #[should_panic(expected = "deprecated_protocol")]
    fn deprecated_before_since_fails() {
        let dir = tempfile::tempdir().expect("temp dir");
        let mut entry = valid_entry("test.bad.depr", ErrorCategory::Budget, 46);
        entry.since_protocol = Some(20);
        entry.deprecated_protocol = Some(15);
        write_taxonomy_file(dir.path(), "test.toml", vec![entry]);

        let _ = lint_dir(dir.path());
    }

    #[test]
    #[should_panic(expected = "related_errors references")]
    fn unresolved_related_error_fails() {
        let dir = tempfile::tempdir().expect("temp dir");
        let mut entry = valid_entry("test.rel", ErrorCategory::Budget, 47);
        entry.related_errors = vec!["nonexistent.id".to_string()];
        write_taxonomy_file(dir.path(), "test.toml", vec![entry]);

        let _ = lint_dir(dir.path());
    }

    #[test]
    #[should_panic(expected = "summary for entry 'test.short' is too short")]
    fn short_summary_fails() {
        let dir = tempfile::tempdir().expect("temp dir");
        let mut entry = valid_entry("test.short", ErrorCategory::Budget, 48);
        entry.summary = "Error occurred".to_string(); // 14 characters
        write_taxonomy_file(dir.path(), "test.toml", vec![entry]);

        let _ = lint_dir(dir.path());
    }

    // ----- New: suggestion structure tests ----------------------------------

    #[test]
    fn fix_with_steps_and_links_passes() {
        use crate::taxonomy::schema::{SuggestionLink, TaxonomyFix};
        let dir = tempfile::tempdir().expect("temp dir");
        let mut entry = valid_entry("test.fix.full", ErrorCategory::Budget, 100);
        entry.suggested_fixes = vec![TaxonomyFix {
            description: "Re-run simulation with the latest SDK version".to_string(),
            difficulty: "easy".to_string(),
            requires_upgrade: false,
            example: None,
            id: None,
            remedy_code: None,
            steps: vec![
                "Install the latest Soroban SDK".to_string(),
                "Re-run simulation against the updated contract".to_string(),
            ],
            links: vec![SuggestionLink {
                label: "Soroban docs".to_string(),
                url: "https://soroban.stellar.org/docs".to_string(),
            }],
        }];
        write_taxonomy_file(dir.path(), "test.toml", vec![entry]);
        assert!(lint_dir(dir.path()).is_ok());
    }

    #[test]
    #[should_panic(expected = "links[0].url '::bad' is not a valid URL")]
    fn fix_with_invalid_link_url_fails() {
        use crate::taxonomy::schema::{SuggestionLink, TaxonomyFix};
        let dir = tempfile::tempdir().expect("temp dir");
        let mut entry = valid_entry("test.fix.badlink", ErrorCategory::Budget, 101);
        entry.suggested_fixes = vec![TaxonomyFix {
            description: "Re-run simulation with the latest SDK version".to_string(),
            difficulty: "easy".to_string(),
            requires_upgrade: false,
            example: None,
            id: None,
            remedy_code: None,
            steps: vec![],
            links: vec![SuggestionLink {
                label: "Bad link".to_string(),
                url: "::bad".to_string(),
            }],
        }];
        write_taxonomy_file(dir.path(), "test.toml", vec![entry]);
        let _ = lint_dir(dir.path());
    }

    #[test]
    #[should_panic(expected = "step[0] is empty")]
    fn fix_with_empty_step_fails() {
        use crate::taxonomy::schema::TaxonomyFix;
        let dir = tempfile::tempdir().expect("temp dir");
        let mut entry = valid_entry("test.fix.emptystep", ErrorCategory::Budget, 102);
        entry.suggested_fixes = vec![TaxonomyFix {
            description: "Re-run simulation with the latest SDK version".to_string(),
            difficulty: "easy".to_string(),
            requires_upgrade: false,
            example: None,
            id: None,
            remedy_code: None,
            steps: vec!["".to_string()],
            links: vec![],
        }];
        write_taxonomy_file(dir.path(), "test.toml", vec![entry]);
        let _ = lint_dir(dir.path());
    }

    // ----- Machine-readable report tests ------------------------------------

    #[test]
    fn report_collects_multiple_errors() {
        let dir = tempfile::tempdir().expect("temp dir");
        // Two entries that share the same (category, code) — produces E015
        write_taxonomy_file(
            dir.path(),
            "test.toml",
            vec![
                valid_entry("test.dup.a", ErrorCategory::Budget, 200),
                valid_entry("test.dup.b", ErrorCategory::Budget, 200),
            ],
        );
        let report = lint_dir_report(dir.path()).expect("lint_dir_report failed");
        assert!(!report.passed);
        assert!(report.diagnostics.iter().any(|d| d.code == "E015"));
    }

    #[test]
    fn report_is_serialisable_to_json() {
        let dir = tempfile::tempdir().expect("temp dir");
        write_taxonomy_file(
            dir.path(),
            "test.toml",
            vec![valid_entry("test.json", ErrorCategory::Budget, 201)],
        );
        let report = lint_dir_report(dir.path()).expect("lint_dir_report failed");
        let json = serde_json::to_string(&report).expect("serialise");
        assert!(json.contains("\"passed\":true"));
    }

    #[test]
    fn run_linter_on_production_taxonomy_data() {
        let mut p = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        p.push("src/taxonomy/data");
        lint_dir(&p).expect("Linter failed on production data");
    }
}
