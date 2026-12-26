#!/usr/bin/env node

const { readFile, writeFile } = require("node:fs/promises");
const path = require("node:path");

const FRONTMATTER_PATTERN = /\A---\n[\s\S]*?\n---\n?/;

function stripMarkdown(value) {
  return value
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*?([^*]+)\*\*?/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function slugify(value) {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Splits a glossary heading such as "ScVal (Stellar Contract Value)" into the
 * primary term and any parenthetical alias. Headings without parentheses keep
 * their full text as the term.
 */
function splitHeading(heading) {
  const match = /^(.*?)\s*\(([^)]+)\)\s*$/.exec(heading.trim());
  if (!match) {
    return { term: heading.trim(), aliases: [] };
  }
  const term = match[1].trim();
  const alias = match[2].trim();
  return { term, aliases: alias ? [alias] : [] };
}

/**
 * Parses the docs glossary MDX into term entries. Every `## Term` section
 * becomes one entry; the trailing "See Also" section is navigation, not a
 * definition, and is skipped.
 */
function parseGlossaryMdx(source) {
  const body = source.replace(FRONTMATTER_PATTERN, "");
  const sections = [];
  let current = null;

  for (const line of body.split(/\r?\n/)) {
    const heading = /^##\s+(.+)$/.exec(line);
    if (heading) {
      if (current) sections.push(current);
      if (heading[1].trim().toLowerCase() === "see also") {
        current = null;
        continue;
      }
      current = { heading: heading[1], body: [] };
      continue;
    }
    if (current) current.body.push(line);
  }
  if (current) sections.push(current);

  const entries = [];
  const warnings = [];

  for (const section of sections) {
    const { term, aliases } = splitHeading(section.heading);
    const definition = stripMarkdown(section.body.join("\n"));

    if (!term || !definition) {
      warnings.push(
        `[build-glossary] section "${section.heading}" has no term or definition; skipped`,
      );
      continue;
    }

    entries.push({ slug: slugify(term), term, aliases, definition });
  }

  return { entries, warnings };
}

function serializeGlossary(entries, sourcePath) {
  const sorted = [...entries].sort((a, b) => a.term.localeCompare(b.term));
  return (
    JSON.stringify({ version: 1, source: sourcePath, terms: sorted }, null, 2) +
    "\n"
  );
}

async function buildGlossaryJson({ inputPath, outputPath, onWarning }) {
  let source;
  try {
    source = await readFile(inputPath, "utf8");
  } catch (error) {
    throw new Error(`Could not read glossary docs file: ${inputPath}`);
  }

  const { entries, warnings } = parseGlossaryMdx(source);
  for (const warning of warnings) {
    if (typeof onWarning === "function") onWarning(warning);
  }
  if (entries.length === 0) {
    throw new Error(`No glossary terms found in ${inputPath}`);
  }

  const serialized = serializeGlossary(
    entries,
    path.relative(process.cwd(), inputPath),
  );

  try {
    await writeFile(outputPath, serialized, "utf8");
  } catch (error) {
    throw new Error(`Could not write glossary JSON file: ${outputPath}`);
  }

  return { serialized, entries, warnings };
}

async function main() {
  const workspaceRoot = path.resolve(__dirname, "..");
  const inputPath = path.join(
    workspaceRoot,
    "docs",
    "concepts",
    "glossary.mdx",
  );
  const outputPath = path.join(
    workspaceRoot,
    "apps",
    "web",
    "public",
    "glossary.json",
  );

  const { entries } = await buildGlossaryJson({
    inputPath,
    outputPath,
    onWarning: (message) => console.warn(message),
  });
  console.log(
    `Generated web glossary JSON (${entries.length} terms) at ${path.relative(workspaceRoot, outputPath)}`,
  );
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = {
  stripMarkdown,
  slugify,
  splitHeading,
  parseGlossaryMdx,
  serializeGlossary,
  buildGlossaryJson,
};
