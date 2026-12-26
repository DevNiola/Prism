import { describe, expect, it } from "vitest";
import {
  buildGlossaryIndex,
  glossaryDocHref,
  type GlossaryEntry,
} from "./glossary";

const entries: GlossaryEntry[] = [
  {
    slug: "budget",
    term: "Budget",
    aliases: [],
    definition: "CPU instruction and memory limits enforced per transaction.",
  },
  {
    slug: "footprint",
    term: "Footprint",
    aliases: [],
    definition: "The ledger entries a transaction declares it will access.",
  },
  {
    slug: "host-functions",
    term: "Host Functions",
    aliases: [],
    definition: "Low-level operations exposed by the Soroban host.",
  },
  {
    slug: "scval",
    term: "ScVal",
    aliases: ["Stellar Contract Value"],
    definition: "The XDR-encoded value type used by contract calls.",
  },
];

const index = buildGlossaryIndex(entries);

function matchedText(text: string): string[] {
  return index.match(text).map((match) => text.slice(match.start, match.end));
}

describe("glossary index", () => {
  it("resolves entries by slug for static labels", () => {
    expect(index.bySlug["budget"]?.term).toBe("Budget");
    expect(index.bySlug["scval"]?.definition).toContain("XDR-encoded");
    expect(index.bySlug["missing"]).toBeUndefined();
  });

  it("matches terms inside report copy regardless of case", () => {
    expect(matchedText("The transaction exceeded its Budget limits.")).toEqual([
      "Budget",
    ]);
    expect(matchedText("the footprint was missing an entry")).toEqual([
      "footprint",
    ]);
  });

  it("matches plural and singular variants of a term", () => {
    expect(matchedText("each host function call consumes budget")).toEqual([
      "host function",
      "budget",
    ]);
    expect(matchedText("declare your host functions upfront")).toEqual([
      "host functions",
    ]);
    expect(matchedText("every auth entry carries a signature")).toEqual([
      "auth entry",
    ]);
  });

  it("matches aliases such as the ScVal long name", () => {
    expect(matchedText("a Stellar Contract Value travels as XDR")).toEqual([
      "Stellar Contract Value",
    ]);
    expect(matchedText("arguments arrive as ScVal")).toEqual(["ScVal"]);
  });

  it("does not match terms embedded inside larger words", () => {
    expect(index.match("ScValuable and budgetscape mention nothing")).toEqual(
      [],
    );
  });

  it("prefers the longest phrase when terms overlap", () => {
    expect(matchedText("host functions boundary")).toEqual(["host functions"]);
  });

  it("returns no matches for text without glossary terms", () => {
    expect(index.match("A plain message about unrelated things.")).toEqual([]);
    expect(index.match("")).toEqual([]);
  });

  it("links each slug to its anchored docs glossary section", () => {
    expect(glossaryDocHref("ledger-sequence")).toBe(
      "https://prism-ddf93e61.mintlify.app/docs/concepts/glossary#ledger-sequence",
    );
  });

  it("tolerates malformed entries without breaking the matcher", () => {
    const messy = buildGlossaryIndex([
      { slug: "ok", term: "Budget", aliases: [], definition: "fine" },
      { slug: "", term: "", aliases: [], definition: "" },
      undefined as unknown as GlossaryEntry,
    ]);
    expect(messy.entries).toHaveLength(1);
    expect(messy.match("budget")).toHaveLength(1);
  });
});
