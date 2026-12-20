import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import GlossaryTerm from "./GlossaryTerm";
import GlossaryText from "./GlossaryText";

// The mock factory is hoisted above the test body, so the fixture entries are
// built inline from the real index builder instead of closing over locals.
vi.mock("@/lib/glossary", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/glossary")>();
  return {
    ...actual,
    loadGlossary: () =>
      actual.buildGlossaryIndex([
        {
          slug: "budget",
          term: "Budget",
          aliases: [],
          definition:
            "CPU instruction and memory limits enforced per transaction.",
        },
        {
          slug: "scval",
          term: "ScVal",
          aliases: ["Stellar Contract Value"],
          definition: "The XDR-encoded value type used by contract calls.",
        },
      ]),
  };
});

describe("GlossaryTerm", () => {
  it("opens the definition on keyboard focus and exposes it as a tooltip", async () => {
    render(<GlossaryTerm slug="budget">Resource Usage</GlossaryTerm>);

    const trigger = await screen.findByRole("button", {
      name: "Resource Usage: show Budget definition",
    });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    fireEvent.focus(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("tooltip").textContent).toContain(
      "CPU instruction and memory limits",
    );
  });

  it("dismisses the tooltip on Escape and via its own close button", async () => {
    render(<GlossaryTerm slug="scval">ScVal preview</GlossaryTerm>);

    const trigger = await screen.findByRole("button", {
      name: "ScVal preview: show ScVal definition",
    });

    fireEvent.click(trigger);
    expect(screen.getByRole("tooltip")).toBeTruthy();

    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();

    fireEvent.click(trigger);
    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss ScVal definition" }),
    );
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("renders plain text while the glossary artifact has not loaded", () => {
    render(<GlossaryTerm slug="unknown-slug">Host label</GlossaryTerm>);
    expect(screen.getByText("Host label")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("GlossaryText", () => {
  it("wraps term occurrences found in report copy", async () => {
    render(
      <GlossaryText text="Arguments decode from ScVal after the budget check." />,
    );

    const scvalTrigger = await screen.findByRole("button", {
      name: /show ScVal definition/,
    });
    const budgetTrigger = await screen.findByRole("button", {
      name: /show Budget definition/,
    });
    expect(scvalTrigger.textContent).toContain("ScVal");
    expect(budgetTrigger.textContent).toContain("budget");
  });

  it("leaves copy without terms untouched", async () => {
    render(<GlossaryText text="A plain explanation with no terminology." />);

    await waitFor(() =>
      expect(
        screen.getByText("A plain explanation with no terminology."),
      ).toBeTruthy(),
    );
    expect(screen.queryByRole("button")).toBeNull();
  });
});
