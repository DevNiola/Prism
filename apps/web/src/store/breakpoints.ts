import { create } from "zustand";

/**
 * A breakpoint scoped to a Soroban contract function. Breakpoints are stored
 * in a flat array (insertion order) so they can be reordered independently of
 * how they are displayed (grouped or flat).
 */
export interface Breakpoint {
  id: string;
  contract: string;
  function: string;
  label: string;
  enabled: boolean;
}

/** A named collection of breakpoints scoped to a contract and network. */
export interface BreakpointCollection {
  name: string;
  contractId: string;
  network: string;
  breakpoints: Breakpoint[];
  updatedAt: string;
}

/** Versioned JSON export format for breakpoint collections. */
export interface ExportedBreakpointCollections {
  version: 1;
  contractId: string;
  network: string;
  exportedAt: string;
  activeCollectionName: string | null;
  breakpoints: Breakpoint[];
  collections: BreakpointCollection[];
}

export interface ScopeLoadResult {
  breakpoints: Breakpoint[];
  collections: BreakpointCollection[];
  corrupted: boolean;
  warning: string | null;
}

export interface ImportResult {
  importedCount: number;
  overwrittenNames: string[];
  activeLoaded: boolean;
}

// ---------------------------------------------------------------------------
// Storage key helpers & defaults
// ---------------------------------------------------------------------------

export const DEFAULT_CONTRACT_ID = "__default__";
export const DEFAULT_NETWORK = "testnet";

function normalizeSegment(value: string, fallback: string): string {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : fallback;
}

/** Build a stable localStorage key for active breakpoints scoped by contract + network. */
export function breakpointsStorageKey(
  contractId: string,
  network: string,
): string {
  const c = normalizeSegment(contractId, DEFAULT_CONTRACT_ID);
  const n = normalizeSegment(network, DEFAULT_NETWORK).toLowerCase();
  return `prism:breakpoints:v1:${n}:${c}`;
}

/** Build a stable localStorage key for named collections scoped by contract + network. */
export function collectionsStorageKey(
  contractId: string,
  network: string,
): string {
  const c = normalizeSegment(contractId, DEFAULT_CONTRACT_ID);
  const n = normalizeSegment(network, DEFAULT_NETWORK).toLowerCase();
  return `prism:breakpoint-collections:v1:${n}:${c}`;
}

let counter = 0;
function nextId(): string {
  counter += 1;
  return `bp-${Date.now()}-${counter}`;
}

/** Default starter breakpoints used when no persisted entry exists for default scope. */
export function createDefaultBreakpoints(contractId?: string): Breakpoint[] {
  if (contractId && contractId !== DEFAULT_CONTRACT_ID) {
    return [];
  }
  return [
    {
      id: "bp-default-1",
      contract: "CAZ5X…Q7N",
      function: "transfer",
      label: "transfer — line 42",
      enabled: true,
    },
    {
      id: "bp-default-2",
      contract: "CAZ5X…Q7N",
      function: "approve",
      label: "approve — line 88",
      enabled: false,
    },
    {
      id: "bp-default-3",
      contract: "C3K9M…2PR",
      function: "mint",
      label: "mint — line 12",
      enabled: true,
    },
  ];
}

// ---------------------------------------------------------------------------
// Shape validation & safe localStorage I/O
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isValidBreakpoint(value: unknown): value is Breakpoint {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    value.id.trim().length > 0 &&
    typeof value.contract === "string" &&
    typeof value.function === "string" &&
    typeof value.label === "string" &&
    typeof value.enabled === "boolean"
  );
}

export function isValidBreakpointCollection(
  value: unknown,
): value is BreakpointCollection {
  if (!isRecord(value)) return false;
  if (typeof value.name !== "string" || value.name.trim().length === 0) {
    return false;
  }
  if (typeof value.contractId !== "string") return false;
  if (typeof value.network !== "string") return false;
  if (typeof value.updatedAt !== "string") return false;
  if (!Array.isArray(value.breakpoints)) return false;
  return value.breakpoints.every(isValidBreakpoint);
}

function breakpointsEqual(a: Breakpoint[], b: Breakpoint[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i];
    const right = b[i];
    if (
      left.contract !== right.contract ||
      left.function !== right.function ||
      left.label !== right.label ||
      left.enabled !== right.enabled
    ) {
      return false;
    }
  }
  return true;
}

function computeUnsavedChanges(
  breakpoints: Breakpoint[],
  collections: BreakpointCollection[],
  activeCollectionName: string | null,
): boolean {
  if (!activeCollectionName) {
    return breakpoints.length > 0;
  }
  const active = collections.find((c) => c.name === activeCollectionName);
  if (!active) {
    return breakpoints.length > 0;
  }
  return !breakpointsEqual(breakpoints, active.breakpoints);
}

function safeWriteStorage(key: string, value: unknown): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore quota / private-browsing storage errors
  }
}

/**
 * Loads and validates persisted breakpoints and named collections for a
 * `(contractId, network)` scope. Discards corrupt entries safely and falls
 * back to defaults with a warning message when storage is corrupted.
 */
export function loadPersistedBreakpointScope(
  contractId: string,
  network: string,
): ScopeLoadResult {
  const defaults = createDefaultBreakpoints(contractId);
  if (typeof window === "undefined") {
    return {
      breakpoints: defaults,
      collections: [],
      corrupted: false,
      warning: null,
    };
  }

  let corrupted = false;
  const warnings: string[] = [];

  // 1. Load active breakpoints
  let breakpoints: Breakpoint[] = defaults;
  const bpKey = breakpointsStorageKey(contractId, network);
  try {
    const rawBp = window.localStorage.getItem(bpKey);
    if (rawBp !== null) {
      const parsed: unknown = JSON.parse(rawBp);
      if (!Array.isArray(parsed)) {
        corrupted = true;
        warnings.push(
          "Corrupt breakpoint data was detected in storage and reset to defaults.",
        );
        safeWriteStorage(bpKey, defaults);
      } else {
        const valid = parsed.filter(isValidBreakpoint);
        if (valid.length !== parsed.length) {
          corrupted = true;
          const discarded = parsed.length - valid.length;
          warnings.push(
            `Discarded ${discarded} corrupt breakpoint ${discarded === 1 ? "entry" : "entries"} from storage.`,
          );
          breakpoints = valid.length > 0 ? valid : defaults;
          safeWriteStorage(bpKey, breakpoints);
        } else {
          breakpoints = valid;
        }
      }
    }
  } catch {
    corrupted = true;
    warnings.push(
      "Corrupt breakpoint data in localStorage could not be parsed and fell back to defaults.",
    );
    breakpoints = defaults;
    safeWriteStorage(bpKey, defaults);
  }

  // 2. Load named collections
  let collections: BreakpointCollection[] = [];
  const colKey = collectionsStorageKey(contractId, network);
  try {
    const rawCol = window.localStorage.getItem(colKey);
    if (rawCol !== null) {
      const parsed: unknown = JSON.parse(rawCol);
      if (!Array.isArray(parsed)) {
        corrupted = true;
        warnings.push(
          "Corrupt breakpoint collections in storage were discarded.",
        );
        safeWriteStorage(colKey, []);
      } else {
        const validCols = parsed.filter(isValidBreakpointCollection);
        if (validCols.length !== parsed.length) {
          corrupted = true;
          const discarded = parsed.length - validCols.length;
          warnings.push(
            `Discarded ${discarded} corrupt breakpoint ${discarded === 1 ? "collection" : "collections"} from storage.`,
          );
          collections = validCols;
          safeWriteStorage(colKey, validCols);
        } else {
          collections = validCols;
        }
      }
    }
  } catch {
    corrupted = true;
    warnings.push(
      "Corrupt breakpoint collections in localStorage could not be parsed and were reset.",
    );
    collections = [];
    safeWriteStorage(colKey, []);
  }

  return {
    breakpoints,
    collections,
    corrupted,
    warning: warnings.length > 0 ? warnings.join(" ") : null,
  };
}

/**
 * Parses and validates an imported JSON payload representing either a full
 * `ExportedBreakpointCollections` bundle, an array of `BreakpointCollection`,
 * or a single `BreakpointCollection`.
 */
export function parseImportedCollectionsJson(
  rawJson: string,
  targetContractId: string,
  targetNetwork: string,
): {
  collections: BreakpointCollection[];
  breakpoints: Breakpoint[] | null;
  activeCollectionName: string | null;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error("Invalid JSON syntax in imported breakpoint collections.");
  }

  const normalizeCollection = (
    col: BreakpointCollection,
  ): BreakpointCollection => ({
    name: col.name.trim(),
    contractId: normalizeSegment(targetContractId, DEFAULT_CONTRACT_ID),
    network: normalizeSegment(targetNetwork, DEFAULT_NETWORK).toLowerCase(),
    breakpoints: col.breakpoints.map((bp) => ({ ...bp })),
    updatedAt: col.updatedAt || new Date().toISOString(),
  });

  // Case 1: Full ExportedBreakpointCollections bundle
  if (isRecord(parsed) && parsed.version === 1) {
    if (!Array.isArray(parsed.collections)) {
      throw new Error("Imported bundle is missing a valid 'collections' array.");
    }
    const invalidCol = parsed.collections.find(
      (c) => !isValidBreakpointCollection(c),
    );
    if (invalidCol !== undefined) {
      throw new Error("Imported bundle contains an invalid breakpoint collection.");
    }

    let breakpoints: Breakpoint[] | null = null;
    if (parsed.breakpoints !== undefined) {
      if (
        !Array.isArray(parsed.breakpoints) ||
        !parsed.breakpoints.every(isValidBreakpoint)
      ) {
        throw new Error("Imported bundle contains invalid breakpoints.");
      }
      breakpoints = parsed.breakpoints.map((bp) => ({ ...bp }));
    }

    const activeCollectionName =
      typeof parsed.activeCollectionName === "string"
        ? parsed.activeCollectionName
        : null;

    return {
      collections: parsed.collections.map(normalizeCollection),
      breakpoints,
      activeCollectionName,
    };
  }

  // Case 2: Single BreakpointCollection object
  if (isValidBreakpointCollection(parsed)) {
    return {
      collections: [normalizeCollection(parsed)],
      breakpoints: null,
      activeCollectionName: null,
    };
  }

  // Case 3: Array of BreakpointCollection objects
  if (Array.isArray(parsed) && parsed.every(isValidBreakpointCollection)) {
    return {
      collections: parsed.map(normalizeCollection),
      breakpoints: null,
      activeCollectionName: null,
    };
  }

  throw new Error(
    "Unsupported or invalid breakpoint collections JSON structure.",
  );
}

// ---------------------------------------------------------------------------
// Store interface & implementation
// ---------------------------------------------------------------------------

interface BreakpointsState {
  contractId: string;
  network: string;
  breakpoints: Breakpoint[];
  collections: BreakpointCollection[];
  activeCollectionName: string | null;
  hasUnsavedChanges: boolean;
  storageWarning: string | null;
  /** When true, the manager renders breakpoints grouped by contract. */
  groupByContract: boolean;
  /** Switch active `(contractId, network)` scope and hydrate from localStorage. */
  setScope: (contractId: string, network: string) => ScopeLoadResult;
  clearStorageWarning: () => void;
  addBreakpoint: (bp: Omit<Breakpoint, "id">) => void;
  removeBreakpoint: (id: string) => void;
  toggleBreakpoint: (id: string) => void;
  /** Move the breakpoint at flat index `from` to flat index `to`. */
  reorderBreakpoints: (from: number, to: number) => void;
  setBreakpoints: (breakpoints: Breakpoint[]) => void;
  setGroupByContract: (v: boolean) => void;
  enableAll: () => void;
  disableAll: () => void;
  /** Toggle every breakpoint to the opposite of the current majority state. */
  toggleAll: () => void;
  clear: () => void;
  /** Save current breakpoints under a named collection in localStorage. */
  saveCollection: (name: string) => { overwritten: boolean };
  /** Load a named collection into the active breakpoints list. */
  loadCollection: (name: string) => boolean;
  /** Delete a named collection from the current scope. */
  deleteCollection: (name: string) => void;
  /** Export the current scope's collections and active breakpoints as JSON. */
  exportCollectionsJson: () => string;
  /** Import collections from JSON (merges by name or replaces all). */
  importCollectionsJson: (
    rawJson: string,
    mode?: "merge" | "replace",
  ) => ImportResult;
}

/** Pure array move used by drag-to-reorder and keyboard reordering. */
function move<T>(arr: T[], from: number, to: number): T[] {
  if (from < 0 || from >= arr.length) return arr;
  if (to < 0 || to >= arr.length) return arr;
  if (from === to) return arr;
  const next = arr.slice();
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

function persistBreakpointsAndDirty(
  state: BreakpointsState,
  nextBreakpoints: Breakpoint[],
): Partial<BreakpointsState> {
  safeWriteStorage(
    breakpointsStorageKey(state.contractId, state.network),
    nextBreakpoints,
  );
  return {
    breakpoints: nextBreakpoints,
    hasUnsavedChanges: computeUnsavedChanges(
      nextBreakpoints,
      state.collections,
      state.activeCollectionName,
    ),
  };
}

export const useBreakpointsStore = create<BreakpointsState>((set, get) => ({
  contractId: DEFAULT_CONTRACT_ID,
  network: DEFAULT_NETWORK,
  breakpoints: createDefaultBreakpoints(DEFAULT_CONTRACT_ID),
  collections: [],
  activeCollectionName: null,
  hasUnsavedChanges: false,
  storageWarning: null,
  groupByContract: false,

  setScope: (contractId, network) => {
    const normalizedContract = normalizeSegment(
      contractId,
      DEFAULT_CONTRACT_ID,
    );
    const normalizedNetwork = normalizeSegment(
      network,
      DEFAULT_NETWORK,
    ).toLowerCase();

    const loaded = loadPersistedBreakpointScope(
      normalizedContract,
      normalizedNetwork,
    );

    set({
      contractId: normalizedContract,
      network: normalizedNetwork,
      breakpoints: loaded.breakpoints,
      collections: loaded.collections,
      activeCollectionName: null,
      hasUnsavedChanges: false,
      storageWarning: loaded.warning,
    });

    return loaded;
  },

  clearStorageWarning: () => set({ storageWarning: null }),

  addBreakpoint: (bp) =>
    set((s) =>
      persistBreakpointsAndDirty(s, [...s.breakpoints, { ...bp, id: nextId() }]),
    ),

  removeBreakpoint: (id) =>
    set((s) =>
      persistBreakpointsAndDirty(
        s,
        s.breakpoints.filter((b) => b.id !== id),
      ),
    ),

  toggleBreakpoint: (id) =>
    set((s) =>
      persistBreakpointsAndDirty(
        s,
        s.breakpoints.map((b) =>
          b.id === id ? { ...b, enabled: !b.enabled } : b,
        ),
      ),
    ),

  reorderBreakpoints: (from, to) =>
    set((s) => persistBreakpointsAndDirty(s, move(s.breakpoints, from, to))),

  setBreakpoints: (breakpoints) =>
    set((s) => persistBreakpointsAndDirty(s, breakpoints)),

  setGroupByContract: (v) => set({ groupByContract: v }),

  enableAll: () =>
    set((s) =>
      persistBreakpointsAndDirty(
        s,
        s.breakpoints.map((b) => ({ ...b, enabled: true })),
      ),
    ),

  disableAll: () =>
    set((s) =>
      persistBreakpointsAndDirty(
        s,
        s.breakpoints.map((b) => ({ ...b, enabled: false })),
      ),
    ),

  toggleAll: () =>
    set((s) => {
      const allEnabled = s.breakpoints.every((b) => b.enabled);
      return persistBreakpointsAndDirty(
        s,
        s.breakpoints.map((b) => ({
          ...b,
          enabled: !allEnabled,
        })),
      );
    }),

  clear: () => set((s) => persistBreakpointsAndDirty(s, [])),

  saveCollection: (rawName) => {
    const name = rawName.trim();
    if (!name) {
      throw new Error("Collection name must not be empty.");
    }

    const state = get();
    const existed = state.collections.some((c) => c.name === name);
    const updatedCollection: BreakpointCollection = {
      name,
      contractId: state.contractId,
      network: state.network,
      breakpoints: state.breakpoints.map((b) => ({ ...b })),
      updatedAt: new Date().toISOString(),
    };

    const nextCollections = existed
      ? state.collections.map((c) => (c.name === name ? updatedCollection : c))
      : [...state.collections, updatedCollection];

    safeWriteStorage(
      collectionsStorageKey(state.contractId, state.network),
      nextCollections,
    );
    safeWriteStorage(
      breakpointsStorageKey(state.contractId, state.network),
      state.breakpoints,
    );

    set({
      collections: nextCollections,
      activeCollectionName: name,
      hasUnsavedChanges: false,
    });

    return { overwritten: existed };
  },

  loadCollection: (name) => {
    const state = get();
    const target = state.collections.find((c) => c.name === name);
    if (!target) {
      return false;
    }

    const cloned = target.breakpoints.map((b) => ({ ...b }));
    safeWriteStorage(
      breakpointsStorageKey(state.contractId, state.network),
      cloned,
    );

    set({
      breakpoints: cloned,
      activeCollectionName: target.name,
      hasUnsavedChanges: false,
    });
    return true;
  },

  deleteCollection: (name) => {
    const state = get();
    const nextCollections = state.collections.filter((c) => c.name !== name);
    safeWriteStorage(
      collectionsStorageKey(state.contractId, state.network),
      nextCollections,
    );

    const nextActive =
      state.activeCollectionName === name ? null : state.activeCollectionName;
    set({
      collections: nextCollections,
      activeCollectionName: nextActive,
      hasUnsavedChanges: computeUnsavedChanges(
        state.breakpoints,
        nextCollections,
        nextActive,
      ),
    });
  },

  exportCollectionsJson: () => {
    const state = get();
    const payload: ExportedBreakpointCollections = {
      version: 1,
      contractId: state.contractId,
      network: state.network,
      exportedAt: new Date().toISOString(),
      activeCollectionName: state.activeCollectionName,
      breakpoints: state.breakpoints.map((b) => ({ ...b })),
      collections: state.collections.map((c) => ({
        ...c,
        breakpoints: c.breakpoints.map((b) => ({ ...b })),
      })),
    };
    return JSON.stringify(payload, null, 2);
  },

  importCollectionsJson: (rawJson, mode = "merge") => {
    const state = get();
    const parsed = parseImportedCollectionsJson(
      rawJson,
      state.contractId,
      state.network,
    );

    const existingByName = new Map(
      state.collections.map((c) => [c.name, c]),
    );
    const overwrittenNames: string[] = [];

    let nextCollections: BreakpointCollection[];
    if (mode === "replace") {
      for (const col of parsed.collections) {
        if (existingByName.has(col.name)) {
          overwrittenNames.push(col.name);
        }
      }
      nextCollections = parsed.collections;
    } else {
      const merged = new Map(existingByName);
      for (const col of parsed.collections) {
        if (merged.has(col.name)) {
          overwrittenNames.push(col.name);
        }
        merged.set(col.name, col);
      }
      nextCollections = Array.from(merged.values());
    }

    safeWriteStorage(
      collectionsStorageKey(state.contractId, state.network),
      nextCollections,
    );

    let nextBreakpoints = state.breakpoints;
    let activeLoaded = false;
    if (parsed.breakpoints !== null) {
      nextBreakpoints = parsed.breakpoints;
      activeLoaded = true;
      safeWriteStorage(
        breakpointsStorageKey(state.contractId, state.network),
        nextBreakpoints,
      );
    }

    const nextActiveName =
      parsed.activeCollectionName &&
      nextCollections.some((c) => c.name === parsed.activeCollectionName)
        ? parsed.activeCollectionName
        : state.activeCollectionName;

    set({
      collections: nextCollections,
      breakpoints: nextBreakpoints,
      activeCollectionName: nextActiveName,
      hasUnsavedChanges: computeUnsavedChanges(
        nextBreakpoints,
        nextCollections,
        nextActiveName,
      ),
    });

    return {
      importedCount: parsed.collections.length,
      overwrittenNames,
      activeLoaded,
    };
  },
}));
