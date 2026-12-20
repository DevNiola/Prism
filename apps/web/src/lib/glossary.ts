/**
 * Client-side access to the Soroban glossary.
 *
 * The single term -> definition mapping lives in `docs/concepts/glossary.mdx`
 * and is compiled to `public/glossary.json` by `scripts/build-glossary.js`,
 * so the docs page remains the only place definitions are authored. The web
 * app fetches that generated artifact instead of embedding its own copy, which
 * keeps the two from drifting apart.
 */

export interface GlossaryEntry {
  slug: string;
  term: string;
  aliases: string[];
  definition: string;
}

export interface GlossaryIndex {
  entries: GlossaryEntry[];
  bySlug: Record<string, GlossaryEntry>;
  /** Matches a term occurrence inside arbitrary report copy. */
  match: (text: string) => GlossaryMatch[];
}

export interface GlossaryMatch {
  start: number;
  end: number;
  entry: GlossaryEntry;
}

export interface GlossaryPayload {
  version?: number;
  terms?: GlossaryEntry[];
}

export const GLOSSARY_URL = "/glossary.json";

export const GLOSSARY_DOC_URL =
  "https://prism-ddf93e61.mintlify.app/docs/concepts/glossary";

export function glossaryDocHref(slug: string): string {
  return `${GLOSSARY_DOC_URL}#${slug}`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Expands a term or alias with simple plural/singular variants so copy like
 * "each host function call" or "budget limits" still links to its entry.
 * Matching is case-insensitive, so only lowercase variants are needed.
 */
function aliasVariants(name: string): string[] {
  const base = name.trim().toLowerCase();
  if (base.length < 3) return [base];

  const variants = new Set([base]);
  const lastWord = /([\w-]+)$/.exec(base)?.[1] ?? base;
  const stem = base.slice(0, base.length - lastWord.length);

  if (lastWord.endsWith("y")) {
    variants.add(`${stem}${lastWord.replace(/y$/, "ies")}`);
  } else if (lastWord.endsWith("ies")) {
    variants.add(`${stem}${lastWord.replace(/ies$/, "y")}`);
  } else if (lastWord.endsWith("s") && !lastWord.endsWith("ss")) {
    variants.add(`${stem}${lastWord.replace(/es$/, "").replace(/s$/, "")}`);
  } else {
    variants.add(`${stem}${lastWord}s`);
  }

  return [...variants].filter((variant) => variant.length >= 3);
}

/**
 * Builds the reusable index shared by every tooltip: a slug lookup for static
 * labels plus one precompiled alternation for scanning report copy. Longer
 * phrases are ordered first so "host functions" wins over a shorter alias.
 */
export function buildGlossaryIndex(entries: GlossaryEntry[]): GlossaryIndex {
  const usable = entries.filter(
    (entry) =>
      typeof entry?.slug === "string" &&
      typeof entry?.term === "string" &&
      typeof entry?.definition === "string" &&
      Array.isArray(entry?.aliases),
  );
  const bySlug: Record<string, GlossaryEntry> = {};
  for (const entry of usable) bySlug[entry.slug] = entry;

  // Track which entry each searchable variant belongs to.
  const variantPairs: Array<{ variant: string; entry: GlossaryEntry }> = [];
  for (const entry of usable) {
    for (const name of [entry.term, ...entry.aliases]) {
      for (const variant of aliasVariants(name)) {
        variantPairs.push({ variant, entry });
      }
    }
  }
  variantPairs.sort((a, b) => b.variant.length - a.variant.length);

  const byVariant = new Map<string, GlossaryEntry>();
  for (const { variant, entry } of variantPairs) {
    if (!byVariant.has(variant)) byVariant.set(variant, entry);
  }

  const alternation = [...byVariant.keys()]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join("|");
  const matcher = alternation
    ? new RegExp(`\\b(${alternation})\\b`, "gi")
    : /\b(?!a)a\b/;

  const match = (text: string): GlossaryMatch[] => {
    if (!text || alternation.length === 0) return [];
    const matches: GlossaryMatch[] = [];
    matcher.lastIndex = 0;
    let hit: RegExpExecArray | null;
    while ((hit = matcher.exec(text)) !== null) {
      const entry = byVariant.get(hit[1].toLowerCase());
      if (entry) {
        matches.push({
          start: hit.index,
          end: hit.index + hit[0].length,
          entry,
        });
      }
    }
    return matches;
  };

  return { entries: usable, bySlug, match };
}

let cachedIndex: GlossaryIndex | null = null;
let inflight: Promise<GlossaryIndex> | null = null;

/**
 * Fetches the generated glossary artifact once per browser session and hands
 * every caller the same index instance, so tooltips across report views share
 * one request and one compiled matcher.
 */
export function loadGlossary(): Promise<GlossaryIndex> {
  if (cachedIndex) return Promise.resolve(cachedIndex);
  if (inflight) return inflight;

  inflight = (async () => {
    try {
      const response = await fetch(GLOSSARY_URL, {
        headers: { accept: "application/json" },
      });
      if (!response.ok)
        throw new Error(`glossary request failed: ${response.status}`);
      const payload = (await response.json()) as
        GlossaryPayload | GlossaryEntry[];
      const terms = Array.isArray(payload) ? payload : (payload.terms ?? []);
      cachedIndex = buildGlossaryIndex(terms);
    } catch (error) {
      // Tooltips degrade to plain text; never break a report render over this.
      console.warn("[glossary] definitions unavailable:", error);
      cachedIndex = buildGlossaryIndex([]);
    }
    return cachedIndex;
  })();

  return inflight;
}

/** Test/refresh hook: clears the shared cache so a fresh fetch occurs. */
export function resetGlossaryCache(): void {
  cachedIndex = null;
  inflight = null;
}
