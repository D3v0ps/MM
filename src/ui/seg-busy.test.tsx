// @vitest-environment jsdom
// Seg busy (närvaroraderna medan ett kommando pågår): klick ignoreras, aria-disabled och aria-busy sätts, fokus stannar
// kvar (ingen disabled på knapparna – som Button pending).
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Seg } from "./form";

afterEach(cleanup);

describe("Seg busy", () => {
  it("busy: klick gör ingenting, knapparna är aria-disabled men inte disabled; utan busy fungerar klick", () => {
    const onChange = vi.fn();
    const { rerender } = render(<Seg ariaLabel="Närvaro" value={null} onValueChange={onChange} options={["Närvarande", "Sen"]} busy />);
    const group = screen.getByRole("group", { name: "Närvaro" });
    expect(group.getAttribute("aria-busy")).toBe("true");
    const btn = screen.getByRole("button", { name: "Närvarande" });
    expect(btn.getAttribute("aria-disabled")).toBe("true");
    expect((btn as HTMLButtonElement).disabled).toBe(false);
    btn.focus();
    fireEvent.click(btn);
    expect(onChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(btn);
    rerender(<Seg ariaLabel="Närvaro" value={null} onValueChange={onChange} options={["Närvarande", "Sen"]} />);
    expect(group.getAttribute("aria-busy")).toBeNull();
    expect(btn.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(btn);
    expect(onChange).toHaveBeenCalledWith("Närvarande");
  });
});

describe("Seg onClear (valfritt enkelval, Karims beslut 2026-12-09 om veckomålet)", () => {
  it("onClear: ett andra klick på det valda tömmer valet; ett annat val byter", () => {
    const onChange = vi.fn();
    const onClear = vi.fn();
    render(<Seg ariaLabel="Veckomål uppnått" value="yes" onValueChange={onChange} onClear={onClear} options={[{ value: "yes", label: "Ja" }, { value: "no", label: "Nej" }]} />);
    const yes = screen.getByRole("button", { name: "Ja" });
    expect(yes.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(yes);
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Nej" }));
    expect(onChange).toHaveBeenLastCalledWith("no");
  });
  it("utan onClear: ett andra klick på det valda behåller valet (obligatoriska val som samlad status och närvaro)", () => {
    const onChange = vi.fn();
    render(<Seg ariaLabel="Samlad status" value="green" onValueChange={onChange} options={[{ value: "green", label: "Grön" }, { value: "red", label: "Röd" }]} />);
    fireEvent.click(screen.getByRole("button", { name: "Grön" }));
    expect(onChange).toHaveBeenLastCalledWith("green");
  });
});
