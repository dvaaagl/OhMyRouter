import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { LandingPage } from "../../src/apps/landing/page";

const STORE = {
  botUrl: "https://t.me/test_bot",
  packages: [{ id: "reguler", name: "Reguler", priceIdr: 13500, activeDays: 14, parallelRequests: 3, recommended: true }],
};

let store: { botUrl: string | null; packages: typeof STORE.packages } = STORE;

function mockCatalog(response: () => Promise<unknown>): void {
  vi.stubGlobal("fetch", vi.fn((url: string) => (url === "/v1/store" ? Promise.resolve({ ok: true, json: () => Promise.resolve(store) }) : response())));
}

const okCatalog = (data: unknown[]) => () => Promise.resolve({ ok: true, json: () => Promise.resolve({ object: "list", data }) });

describe("LandingPage", () => {
  beforeEach(() => {
    window.localStorage?.clear?.();
    document.documentElement.dataset.theme = "dark";
    store = STORE;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test("states the offer and lists live models from the public catalog", async () => {
    mockCatalog(okCatalog([{ id: "openai/gpt-x", provider: "openai", name: null, contextTokens: 256000 }]));
    render(<LandingPage />);

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Satu router untuk");
    // The hero receipt also prints the first live model, so look inside the catalog itself.
    const catalog = within(document.getElementById("model") as HTMLElement);
    expect(await catalog.findByText("openai/gpt-x")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/v1/catalog", expect.anything());
    expect(screen.getByText("256K konteks")).toBeInTheDocument();
  });

  test("shows an honest empty state instead of invented models", async () => {
    mockCatalog(okCatalog([]));
    render(<LandingPage />);
    expect(await screen.findByText(/Belum ada model aktif/)).toBeInTheDocument();
  });

  test("offers a retry when the catalog fails", async () => {
    mockCatalog(() => Promise.resolve({ ok: false, status: 500 }));
    render(<LandingPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Coba lagi" }));
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === "/v1/catalog")).toHaveLength(2));
  });

  test("keeps buy buttons disabled until the bot is configured", async () => {
    store = { ...STORE, botUrl: null };
    mockCatalog(okCatalog([]));
    render(<LandingPage />);
    expect((await screen.findAllByText("Rp13.500"))[0]).toBeInTheDocument();
    for (const button of screen.getAllByRole("button", { name: "Beli via Telegram" })) expect(button).toBeDisabled();
  });

  test("shows store packages and deep-links each one to the bot", async () => {
    mockCatalog(okCatalog([]));
    render(<LandingPage />);
    expect((await screen.findAllByText("Rp13.500"))[0]).toBeInTheDocument();
    // The quota row of the package card names the unlimited token allowance.
    expect(within(document.getElementById("harga") as HTMLElement).getByText(/Token: Unlimited/)).toBeInTheDocument();
    const links = await screen.findAllByRole("link", { name: "Beli via Telegram" });
    expect(links.map((link) => link.getAttribute("href"))).toContain("https://t.me/test_bot?start=buy_reguler");
  });

  test("switches language and theme", async () => {
    mockCatalog(okCatalog([]));
    render(<LandingPage />);
    fireEvent.click(screen.getByRole("button", { name: "Ganti bahasa ke English" }));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("One router for");
    expect(document.documentElement.lang).toBe("en");
    fireEvent.click(screen.getByRole("button", { name: "Switch to light theme" }));
    expect(document.documentElement.dataset.theme).toBe("light");
    await screen.findByText(/No active models yet/);
  });

  test("reroutes the request on the failover board and tells the strands", async () => {
    mockCatalog(okCatalog([]));
    render(<LandingPage />);
    const board = document.querySelector("[data-board]") as HTMLElement;
    expect(board.dataset.board).toBe("0 2 1");
    fireEvent.click(screen.getByRole("switch", { name: "Jalur B" }));
    expect(screen.getByText("Dijawab lewat jalur C")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("switch", { name: "Jalur C" }));
    expect(screen.getByText(/Semua jalur mati/)).toBeInTheDocument();
    expect(board.dataset.board).toBe("0 0 0");
    (await screen.findAllByText("Rp13.500"))[0];
  });

  test("filters models by family, fills the chosen model in, and prices each day", async () => {
    const row = (id: string) => ({ id, provider: "omop", name: null, contextTokens: null });
    mockCatalog(okCatalog(["alpha-1", "alpha-2", "beta-1", "beta-2"].map(row)));
    render(<LandingPage />);
    fireEvent.click(await screen.findByRole("tab", { name: "beta" }));
    const catalog = within(document.getElementById("model") as HTMLElement);
    expect(catalog.queryByText("alpha-1")).not.toBeInTheDocument();
    expect(catalog.getByText("beta-2")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "beta-1" } });
    expect(document.getElementById("quick-code")).toHaveTextContent('ANTHROPIC_MODEL="beta-1"');
    expect(await screen.findByText("Rp964 per hari")).toBeInTheDocument();
  });

  test("follows the chosen package through the checkout", async () => {
    store = { ...STORE, packages: [...STORE.packages, { id: "pro", name: "Pro", priceIdr: 48000, activeDays: 14, parallelRequests: 10, recommended: false }] };
    mockCatalog(okCatalog([]));
    render(<LandingPage />);
    const checkout = within(document.getElementById("beli") as HTMLElement);
    expect(await checkout.findByRole("radio", { name: /Reguler/ })).toBeChecked();
    fireEvent.click(checkout.getByRole("radio", { name: /Pro/ }));
    expect(checkout.getByRole("link", { name: "Beli Pro" })).toHaveAttribute("href", "https://t.me/test_bot?start=buy_pro");
    expect(checkout.getAllByText("Rp48.000")).toHaveLength(2);
  });
});
