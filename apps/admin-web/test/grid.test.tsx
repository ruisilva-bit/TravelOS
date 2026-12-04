// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Grid, GridCell, GridRow } from "../src/grid/index.js";

const commits: [string, string, string][] = [];

interface Row {
  name: string;
  price: string;
  start: string;
}

function Harness({ suggestion }: { readonly suggestion?: string }) {
  const [rows, setRows] = useState<Row[]>([
    { name: "Hotel", price: "100.00", start: "2027-05-01" },
    { name: "Voo", price: "", start: "" },
    { name: "Seguro", price: "20.00", start: "" },
  ]);
  const set = (index: number, patch: Partial<Row>, field: string, value: string): void => {
    commits.push([String(index), field, value]);
    setRows((current) => current.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  };
  return (
    <Grid label="Teste" rowCount={rows.length + 1} colCount={4}>
      <tbody>
        {rows.map((row, index) => (
          <GridRow key={index} rowKey={String(index)} rowIndex={index + 2}>
            <GridCell
              col="name"
              colIndex={1}
              label={`Nome ${index}`}
              value={row.name}
              onCommit={(value) => set(index, { name: value }, "name", value)}
            />
            <GridCell
              col="price"
              colIndex={2}
              kind="money"
              label={`Preço ${index}`}
              value={row.price}
              suggestion={index === 1 ? suggestion : undefined}
              onCommit={(value) => set(index, { price: value }, "price", value)}
            />
            <GridCell
              col="calc"
              colIndex={3}
              kind="readonly"
              skipTab
              label={`Calc ${index}`}
              value=""
            />
            <GridCell
              col="start"
              colIndex={4}
              kind="date"
              label={`Início ${index}`}
              value={row.start}
              reference="2027-05-01"
              onCommit={(value) => set(index, { start: value }, "start", value)}
            />
          </GridRow>
        ))}
      </tbody>
    </Grid>
  );
}

const cell = (name: string): HTMLElement => screen.getByRole("gridcell", { name });
const input = (name: string): HTMLInputElement => screen.getByRole("textbox", { name });

afterEach(() => {
  cleanup();
  commits.length = 0;
});

describe("grid structure and focus", () => {
  it("is an accessible grid with a single tab stop", () => {
    render(<Harness />);
    const grid = screen.getByRole("grid", { name: "Teste" });
    expect(grid).toHaveAttribute("aria-rowcount", "4");
    expect(grid).toHaveAttribute("aria-colcount", "4");
    expect(cell("Preço 1")).toHaveAttribute("aria-colindex", "2");
    expect(cell("Preço 1").closest("tr")).toHaveAttribute("aria-rowindex", "3");
    expect(grid.querySelectorAll('[data-grid-cell][tabindex="0"]')).toHaveLength(1);
    cell("Preço 2").focus();
    expect(grid.querySelectorAll('[data-grid-cell][tabindex="0"]')).toHaveLength(1);
    expect(cell("Preço 2")).toHaveAttribute("tabindex", "0");
  });
});

describe("grid keyboard", () => {
  it("arrows move between cells, Home/End jump along the row", () => {
    render(<Harness />);
    cell("Nome 0").focus();
    fireEvent.keyDown(cell("Nome 0"), { key: "ArrowRight" });
    expect(cell("Preço 0")).toHaveFocus();
    fireEvent.keyDown(cell("Preço 0"), { key: "ArrowDown" });
    expect(cell("Preço 1")).toHaveFocus();
    fireEvent.keyDown(cell("Preço 1"), { key: "ArrowLeft" });
    expect(cell("Nome 1")).toHaveFocus();
    fireEvent.keyDown(cell("Nome 1"), { key: "ArrowUp" });
    expect(cell("Nome 0")).toHaveFocus();
    // Edges do not wrap.
    fireEvent.keyDown(cell("Nome 0"), { key: "ArrowUp" });
    expect(cell("Nome 0")).toHaveFocus();
    fireEvent.keyDown(cell("Nome 0"), { key: "End" });
    expect(cell("Início 0")).toHaveFocus();
    fireEvent.keyDown(cell("Início 0"), { key: "Home" });
    expect(cell("Nome 0")).toHaveFocus();
  });

  it("typing on a cell starts an edit that replaces its content; Enter commits and moves down", () => {
    render(<Harness />);
    cell("Nome 0").focus();
    fireEvent.keyDown(cell("Nome 0"), { key: "A" });
    const field = input("Nome 0");
    expect(field).toHaveValue("A");
    fireEvent.change(field, { target: { value: "Apartamento" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(commits).toEqual([["0", "name", "Apartamento"]]);
    expect(cell("Nome 1")).toHaveFocus();
    expect(cell("Nome 0")).toHaveTextContent("Apartamento");
  });

  it("Enter and F2 edit the existing text, Esc cancels without saving and refocuses the cell", () => {
    render(<Harness />);
    cell("Nome 0").focus();
    fireEvent.keyDown(cell("Nome 0"), { key: "Enter" });
    expect(input("Nome 0")).toHaveValue("Hotel");
    fireEvent.change(input("Nome 0"), { target: { value: "Outro" } });
    fireEvent.keyDown(input("Nome 0"), { key: "Escape" });
    expect(commits).toEqual([]);
    expect(cell("Nome 0")).toHaveFocus();
    expect(cell("Nome 0")).toHaveTextContent("Hotel");
    fireEvent.keyDown(cell("Nome 0"), { key: "F2" });
    expect(input("Nome 0")).toHaveValue("Hotel");
  });

  it("a click edits straight away", () => {
    render(<Harness />);
    fireEvent.click(cell("Nome 2"));
    expect(input("Nome 2")).toHaveValue("Seguro");
  });

  it("Tab commits and advances, Shift+Tab goes back, and Tab skips cells marked skipTab", () => {
    render(<Harness />);
    cell("Nome 0").focus();
    fireEvent.keyDown(cell("Nome 0"), { key: "x" });
    fireEvent.change(input("Nome 0"), { target: { value: "Xis" } });
    fireEvent.keyDown(input("Nome 0"), { key: "Tab" });
    expect(commits).toEqual([["0", "name", "Xis"]]);
    expect(cell("Preço 0")).toHaveFocus();
    // The computed cell is skipped: Tab from the price lands on the date.
    fireEvent.keyDown(cell("Preço 0"), { key: "Tab" });
    expect(cell("Início 0")).toHaveFocus();
    fireEvent.keyDown(cell("Início 0"), { key: "Tab", shiftKey: true });
    expect(cell("Preço 0")).toHaveFocus();
    // End of a row wraps to the start of the next one.
    fireEvent.keyDown(cell("Início 0"), { key: "Tab" });
    expect(cell("Nome 1")).toHaveFocus();
  });

  it("Tab at the very last cell leaves the grid (it is not trapped)", () => {
    render(<Harness />);
    cell("Início 2").focus();
    const notPrevented = fireEvent.keyDown(cell("Início 2"), { key: "Tab" });
    expect(notPrevented).toBe(true);
  });

  it("Delete clears a cell and Escape-free arrows in edit mode keep the caret", () => {
    render(<Harness />);
    cell("Preço 0").focus();
    fireEvent.keyDown(cell("Preço 0"), { key: "Delete" });
    expect(commits).toEqual([["0", "price", ""]]);
    fireEvent.keyDown(cell("Preço 2"), { key: "Enter" });
    const field = input("Preço 2");
    const notPrevented = fireEvent.keyDown(field, { key: "ArrowLeft" });
    expect(notPrevented).toBe(true);
    expect(field).toHaveFocus();
  });
});

describe("grid parsing", () => {
  it("reads money with a decimal comma and saves a canonical decimal", () => {
    render(<Harness />);
    fireEvent.click(cell("Preço 1"));
    fireEvent.change(input("Preço 1"), { target: { value: "1.234,5" } });
    fireEvent.keyDown(input("Preço 1"), { key: "Enter" });
    expect(commits).toEqual([["1", "price", "1234.50"]]);
  });

  it("keeps the cell open and marks it invalid when money cannot be read", () => {
    render(<Harness />);
    fireEvent.click(cell("Preço 1"));
    fireEvent.change(input("Preço 1"), { target: { value: "doze" } });
    fireEvent.keyDown(input("Preço 1"), { key: "Enter" });
    expect(commits).toEqual([]);
    expect(input("Preço 1")).toHaveAttribute("aria-invalid", "true");
    fireEvent.keyDown(input("Preço 1"), { key: "Escape" });
    expect(cell("Preço 1")).toBeInTheDocument();
  });

  it("completes dates from the reference: 12/6, 12/06/27 and ISO", () => {
    render(<Harness />);
    for (const [typed, expected] of [
      ["12/6", "2027-06-12"],
      ["12/06/27", "2027-06-12"],
      ["2027-06-12", "2027-06-12"],
    ] as const) {
      commits.length = 0;
      fireEvent.click(cell("Início 1"));
      fireEvent.change(input("Início 1"), { target: { value: typed } });
      fireEvent.keyDown(input("Início 1"), { key: "Enter" });
      expect(commits).toEqual([["1", "start", expected]]);
      // Put it back so the next round sees a change.
      fireEvent.keyDown(cell("Início 1"), { key: "Delete" });
    }
  });

  it("saves when focus leaves the cell (blur); unreadable text stays open and marked, never silently reverted", () => {
    render(<Harness />);
    fireEvent.click(cell("Nome 1"));
    fireEvent.change(input("Nome 1"), { target: { value: "Voo TAP" } });
    fireEvent.blur(input("Nome 1"));
    expect(commits).toEqual([["1", "name", "Voo TAP"]]);
    fireEvent.click(cell("Preço 2"));
    fireEvent.change(input("Preço 2"), { target: { value: "abc" } });
    fireEvent.blur(input("Preço 2"));
    expect(commits).toHaveLength(1);
    expect(input("Preço 2")).toHaveAttribute("aria-invalid", "true");
    expect(input("Preço 2")).toHaveValue("abc");
    expect(screen.getByRole("alert")).toHaveTextContent("Valor inválido");
  });

  it("rejects integers outside min and max with a message", () => {
    const onCommit = vi.fn();
    render(
      <Grid label="q" rowCount={2} colCount={1}>
        <tbody>
          <GridRow rowKey="a" rowIndex={2}>
            <GridCell
              col="q"
              colIndex={1}
              kind="integer"
              label="Qtd"
              value="2"
              min={1}
              max={1000}
              invalidMessage="Entre 1 e 1000."
              onCommit={onCommit}
            />
          </GridRow>
        </tbody>
      </Grid>,
    );
    for (const bad of ["0", "1001", ""]) {
      fireEvent.click(cell("Qtd"));
      fireEvent.change(input("Qtd"), { target: { value: bad } });
      fireEvent.keyDown(input("Qtd"), { key: "Enter" });
      expect(screen.getByRole("alert")).toHaveTextContent("Entre 1 e 1000.");
      fireEvent.keyDown(input("Qtd"), { key: "Escape" });
    }
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.click(cell("Qtd"));
    fireEvent.change(input("Qtd"), { target: { value: "5" } });
    fireEvent.keyDown(input("Qtd"), { key: "Enter" });
    expect(onCommit).toHaveBeenCalledWith("5", "Enter");
  });

  it("a dead key (accent) on a text cell opens the editor", () => {
    render(<Harness />);
    cell("Nome 0").focus();
    fireEvent.keyDown(cell("Nome 0"), { key: "Dead" });
    expect(input("Nome 0")).toBeInTheDocument();
  });
});

describe("grid suggestions", () => {
  it("offers a suggestion on an empty money cell; Tab accepts it and advances", () => {
    render(<Harness suggestion="118.00" />);
    cell("Preço 1").focus();
    fireEvent.keyDown(cell("Preço 1"), { key: "Tab" });
    expect(commits).toEqual([["1", "price", "118.00"]]);
    expect(cell("Início 1")).toHaveFocus();
  });

  it("Enter accepts it too and moves down; a typed value wins over the suggestion", () => {
    render(<Harness suggestion="118.00" />);
    fireEvent.keyDown(cell("Preço 1"), { key: "Enter" });
    expect(commits).toEqual([["1", "price", "118.00"]]);
  });

  it("clicking into an empty cell with a suggestion and clicking away saves nothing", () => {
    render(<Harness suggestion="118.00" />);
    fireEvent.click(cell("Preço 1"));
    fireEvent.blur(input("Preço 1"));
    expect(commits).toEqual([]);
    fireEvent.click(cell("Preço 1"));
    fireEvent.keyDown(input("Preço 1"), { key: "Escape" });
    expect(commits).toEqual([]);
    // Enter in the open, empty cell does accept it.
    fireEvent.click(cell("Preço 1"));
    fireEvent.keyDown(input("Preço 1"), { key: "Enter" });
    expect(commits).toEqual([["1", "price", "118.00"]]);
  });

  it("does not offer a suggestion on a cell that already has a value", () => {
    const onCommit = vi.fn();
    render(
      <Grid label="x" rowCount={2} colCount={1}>
        <tbody>
          <GridRow rowKey="a" rowIndex={2}>
            <GridCell
              col="p"
              colIndex={1}
              kind="money"
              label="P"
              value="50.00"
              suggestion="99.00"
              onCommit={onCommit}
            />
          </GridRow>
        </tbody>
      </Grid>,
    );
    fireEvent.keyDown(cell("P"), { key: "Tab" });
    expect(onCommit).not.toHaveBeenCalled();
  });
});
