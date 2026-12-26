//! Taxonomy Linter — validate taxonomy TOML files against the schema.
//!
//! Usage:
//!   taxonomy_linter [--format <text|json>] [<directory>]
//!
//! Flags:
//!   --format text   Human-readable output (default)
//!   --format json   Machine-readable JSON — suitable for CI consumers
//!
//! Defaults to `crates/core/src/taxonomy/data` when no directory argument is
//! given.  Exits with status 0 if no error-level diagnostics are produced, 1
//! otherwise.

use std::path::PathBuf;
use std::process;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum OutputFormat {
    Text,
    Json,
}

fn main() {
    let mut format = OutputFormat::Text;
    let mut dir_arg: Option<PathBuf> = None;

    let mut args = std::env::args_os().skip(1).peekable();
    while let Some(arg) = args.next() {
        match arg.to_str().unwrap_or("") {
            "--format" => {
                let val = args
                    .next()
                    .unwrap_or_else(|| {
                        eprintln!("error: --format requires a value (text|json)");
                        process::exit(1);
                    });
                match val.to_str().unwrap_or("") {
                    "text" => format = OutputFormat::Text,
                    "json" => format = OutputFormat::Json,
                    other => {
                        eprintln!("error: unknown format '{other}', expected text or json");
                        process::exit(1);
                    }
                }
            }
            _ => {
                dir_arg = Some(PathBuf::from(arg));
            }
        }
    }

    let dir: PathBuf = dir_arg.unwrap_or_else(|| {
        let mut p = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        p.push("src/taxonomy/data");
        p
    });

    if !dir.is_dir() {
        eprintln!("error: '{}' is not a directory", dir.display());
        process::exit(1);
    }

    let report = match grat_core::taxonomy::linter::lint_dir_report(&dir) {
        Ok(r) => r,
        Err(e) => {
            eprintln!("error: lint_dir_report execution failed: {e}");
            process::exit(1);
        }
    };

    match format {
        OutputFormat::Json => {
            match serde_json::to_string_pretty(&report) {
                Ok(json) => println!("{json}"),
                Err(e) => {
                    eprintln!("error: failed to serialise report: {e}");
                    process::exit(1);
                }
            }
        }
        OutputFormat::Text => {
            if report.diagnostics.is_empty() {
                println!("✅  No issues found in {}", dir.display());
            } else {
                for d in &report.diagnostics {
                    let level = match d.level {
                        grat_core::taxonomy::linter::DiagnosticLevel::Error => "error",
                        grat_core::taxonomy::linter::DiagnosticLevel::Warning => "warning",
                    };
                    eprintln!(
                        "{}[{}]: {}:{} — {}",
                        level, d.code, d.file, d.line, d.message
                    );
                }
                if report.passed {
                    println!(
                        "⚠️   {} warning(s) in {}",
                        report.diagnostics.len(),
                        dir.display()
                    );
                } else {
                    let errors = report
                        .diagnostics
                        .iter()
                        .filter(|d| d.level == grat_core::taxonomy::linter::DiagnosticLevel::Error)
                        .count();
                    eprintln!(
                        "❌  {} error(s) in {}",
                        errors,
                        dir.display()
                    );
                }
            }
        }
    }

    if !report.passed {
        process::exit(1);
    }
}
