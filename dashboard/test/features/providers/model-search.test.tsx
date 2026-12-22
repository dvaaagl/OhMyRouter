import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, test } from "vitest";

import { filterModels, ModelSearchBar } from "../../../src/features/providers/model-search";

const ids = ["anthropic/claude-opus-4.7", "anthropic/claude-sonnet-5", "MiniMax-H3", "amazon/ergo-1.0"];

describe("provider model search", () => {
  test("every word must appear, in any order, case-insensitive", () => {
    expect(filterModels(ids, "4.7 OPUS", (id) => id)).toEqual(["anthropic/claude-opus-4.7"]);
    expect(filterModels(ids, "claude", (id) => id)).toHaveLength(2);
    expect(filterModels(ids, "   ", (id) => id)).toEqual(ids);
    expect(filterModels(ids, "gpt", (id) => id)).toEqual([]);
  });

  test("the bar shows the match count and clears with Escape", async () => {
    const user = userEvent.setup();
    function Harness() {
      const [query, setQuery] = useState("");
      return <ModelSearchBar value={query} onChange={setQuery} shown={filterModels(ids, query, (id) => id).length} total={ids.length} />;
    }
    render(<Harness />);
    expect(screen.getByText("4 models")).toBeInTheDocument();
    await user.type(screen.getByRole("searchbox", { name: "Search models" }), "claude");
    expect(screen.getByText("2 of 4")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.getByText("4 models")).toBeInTheDocument();
  });

  test("nothing renders for a provider without models", () => {
    const { container } = render(<ModelSearchBar value="" onChange={() => undefined} shown={0} total={0} />);
    expect(container.innerHTML).toBe("");
  });
});
