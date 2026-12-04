// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CategoryChip, MenuButton, NumberStepper } from "../src/index.js";

afterEach(cleanup);

describe("CategoryChip", () => {
  it("carries the category tone", () => {
    render(<CategoryChip tone="car">Aluguer</CategoryChip>);
    expect(screen.getByText("Aluguer")).toHaveAttribute("data-category", "car");
  });
});

describe("MenuButton", () => {
  it("opens, moves with arrows, selects and closes", () => {
    const first = vi.fn();
    const second = vi.fn();
    render(
      <MenuButton
        label="Ações"
        items={[
          { key: "a", label: "Duplicar", onSelect: first },
          { key: "b", label: "Apagar", onSelect: second, tone: "danger" },
        ]}
      />,
    );
    const trigger = screen.getByRole("button", { name: "Ações" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(trigger);
    const menu = screen.getByRole("menu");
    expect(screen.getByRole("menuitem", { name: "Duplicar" })).toHaveFocus();
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(screen.getByRole("menuitem", { name: "Apagar" })).toHaveFocus();
    fireEvent.click(screen.getByRole("menuitem", { name: "Apagar" }));
    expect(second).toHaveBeenCalledOnce();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger).toHaveFocus();
  });
});

describe("NumberStepper", () => {
  it("steps within bounds and commits typed values on blur", () => {
    const onChange = vi.fn();
    render(<NumberStepper label="Adultos" value={1} min={1} max={4} onChange={onChange} />);
    expect(screen.getByRole("button", { name: "Diminuir adultos" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Aumentar adultos" }));
    expect(onChange).toHaveBeenLastCalledWith(2);
    const input = screen.getByLabelText("Adultos");
    fireEvent.change(input, { target: { value: "9" } });
    fireEvent.blur(input);
    expect(onChange).toHaveBeenLastCalledWith(4);
  });
});
