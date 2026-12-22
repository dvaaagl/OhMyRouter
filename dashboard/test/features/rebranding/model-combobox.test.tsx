import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, test } from "vitest";

import { FallbackPicker, ModelCombobox } from "../../../src/features/rebranding/model-combobox";

const catalog = [
  { id: "SubQ/subq-savant-1.4", provider: "SubQ" },
  { id: "SubQ/subq-savant-latest", provider: "SubQ" },
  { id: "sensenova/sensenova-6.8-flash", provider: "sensenova" },
];

function Single({ initial = "" }: { readonly initial?: string }) {
  const [value, setValue] = useState(initial);
  return <><ModelCombobox id="target" value={value} catalog={catalog} onChange={setValue} /><output data-testid="value">{value}</output></>;
}

function Multi() {
  const [values, setValues] = useState<string[]>([]);
  return <><FallbackPicker id="fb" values={values} catalog={catalog} exclude="SubQ/subq-savant-1.4" max={2} onChange={setValues} /><output data-testid="values">{values.join(",")}</output></>;
}

describe("model combobox", () => {
  test("search narrows the list and Enter picks the highlighted model", async () => {
    const user = userEvent.setup();
    render(<Single />);
    await user.click(screen.getByRole("button", { name: /choose a model/i }));
    await user.keyboard("savant latest");
    expect(screen.getAllByRole("option")).toHaveLength(1);
    await user.keyboard("{Enter}");
    expect(screen.getByTestId("value").textContent).toBe("SubQ/subq-savant-latest");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  test("provider chips filter, arrows move and Escape closes", async () => {
    const user = userEvent.setup();
    render(<Single />);
    await user.click(screen.getByRole("button", { name: /choose a model/i }));
    await user.click(screen.getByRole("button", { name: /^sensenova/ }));
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["sensenova/sensenova-6.8-flash"]);
    await user.click(screen.getByRole("button", { name: /^All/ }));
    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowUp}{Enter}");
    expect(screen.getByTestId("value").textContent).toBe("SubQ/subq-savant-1.4");
    await user.click(screen.getByRole("button", { name: /subq-savant-1\.4/ }));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  test("a model that is no longer active is flagged", () => {
    render(<Single initial="gone/old-model" />);
    expect(screen.getByText("not active")).toBeInTheDocument();
  });

  test("fallbacks add as chips, skip the target and stop at the maximum", async () => {
    const user = userEvent.setup();
    render(<Multi />);
    await user.click(screen.getByRole("button", { name: /add fallback/i }));
    expect(screen.getAllByRole("option").map((option) => option.textContent)).not.toContain("SubQ/subq-savant-1.4");
    await user.keyboard("flash{Enter}");
    await user.click(screen.getByRole("button", { name: /^add$/i }));
    await user.keyboard("{Enter}");
    expect(screen.getByTestId("values").textContent).toBe("sensenova/sensenova-6.8-flash,SubQ/subq-savant-latest");
    expect(screen.getByText("Max 2")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Remove fallback sensenova/sensenova-6.8-flash" }));
    expect(screen.getByTestId("values").textContent).toBe("SubQ/subq-savant-latest");
  });
});
