/**
 * TypeScript mirror of `crates/core/src/types/report.rs`.
 *
 * Only the fields the server renders are modelled; every field is optional so
 * partial reports (for example mid-stream snapshots) still render instead of
 * failing the whole request.
 */

export type ReportSeverity = "info" | "warning" | "error" | "fatal";

export interface AuthEntryInfo {
  auth_type: string;
  address: string;
  contract_id?: string | null;
}

export interface RootCause {
  description: string;
  likelihood: string;
}

export interface SuggestedFix {
  description: string;
  difficulty?: string;
  requires_upgrade?: boolean;
  example?: string | null;
  id?: string;
  remedy_code?: string | null;
}

export interface ContractErrorInfo {
  contract_id: string;
  error_code: number;
  error_name?: string | null;
  doc_comment?: string | null;
  learn_more?: string;
}

export interface ResourceSummary {
  cpu_instructions_used?: number;
  cpu_instructions_limit?: number;
  memory_bytes_used?: number;
  memory_bytes_limit?: number;
  read_bytes?: number;
  read_bytes_limit?: number;
  write_bytes?: number;
  write_bytes_limit?: number;
}

export interface TransactionContext {
  tx_hash?: string;
  ledger_sequence?: number;
  function_name?: string | null;
  arguments?: string[];
  return_value?: string | null;
  fee?: Record<string, number>;
  resources?: ResourceSummary;
  operation_index?: number | null;
  operation_count?: number | null;
}

export interface FailureAttribution {
  contract_address: string;
  function_name?: string | null;
  call_depth?: number;
  origin_description?: string;
}

export interface DiagnosticReport {
  error_category: string;
  error_code: number;
  error_name: string;
  summary: string;
  detailed_explanation: string;
  severity?: ReportSeverity | string;
  root_causes?: RootCause[];
  suggested_fixes?: SuggestedFix[];
  contract_error?: ContractErrorInfo | null;
  transaction_context?: TransactionContext | null;
  related_errors?: string[];
  cross_contract_attribution?: FailureAttribution | null;
  auth_signatures?: string[];
  auth_entries?: AuthEntryInfo[];
  failing_contract_id?: string | null;
  nested_reports?: DiagnosticReport[];
  protocol_version?: number | null;
  learn_more?: string;
}

export interface RenderedReportMeta {
  /** Transaction hash the report belongs to (echoed for convenience). */
  txHash?: string;
  /** Network identifier the replay ran against. */
  network?: string;
}
