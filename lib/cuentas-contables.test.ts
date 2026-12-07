import { describe, expect, it } from "vitest";
import { accountsFor, parseAccountRows, parseMovement, parseProrratea } from "./cuentas-contables";

const HEAD = ["codigo producto", "cta_debito", "nombre_deb", "cta_credito", "nombre_cre"];

describe("parseAccountRows", () => {
  it("lee el formato base y limpia el espacio no separable del ERP", () => {
    const r = parseAccountRows([
      HEAD,
      ["01-CAM-LAR-0001", "1.2.03.01.001", "ANIMALES VIVOS EN CRECIMIENTO", "1.1.03.01.001 ", "INV. DE MATERIALES DIRECTOS MPD."],
    ]);
    expect(r.errors).toEqual([]);
    expect(r.rows).toEqual([{
      product_code: "01-CAM-LAR-0001", product_name: null, movement: "todos",
      debit_account: "1.2.03.01.001", debit_name: "ANIMALES VIVOS EN CRECIMIENTO",
      credit_account: "1.1.03.01.001", credit_name: "INV. DE MATERIALES DIRECTOS MPD.",
      prorratea: null,
    }]);
  });

  it("acepta columnas opcionales de movimiento y nombre, en cualquier orden", () => {
    const r = parseAccountRows([
      ["Movimiento", "Código producto", "Nombre producto", "cta_credito", "cta_debito"],
      ["Siembra", "01-CAM-LAR-0001", "Larva", "1.1.03.01.001", "1.2.03.01.001"],
    ]);
    expect(r.errors).toEqual([]);
    expect(r.rows[0]).toMatchObject({ movement: "siembra", product_name: "Larva", debit_account: "1.2.03.01.001", credit_account: "1.1.03.01.001" });
  });

  it("sin encabezados usa el orden del formato base", () => {
    const r = parseAccountRows([["02-ALI-ADA-0004", "1.2.03.01.001", "", "1.1.03.01.001", ""]]);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].debit_name).toBeNull();
  });

  it("informa filas con errores con su número de fila y omite las vacías", () => {
    const r = parseAccountRows([
      [...HEAD, "movimiento"],
      [],
      ["", "1.2", "", "1.1", ""],
      ["X", "ABC", "", "1.1", ""],
      ["Y", "1.2", "", "1.1", "", "inventado"],
    ]);
    expect(r.rows).toEqual([]);
    expect(r.errors).toHaveLength(3);
    expect(r.errors[0]).toMatch(/^Fila 3: falta el código/);
    expect(r.errors[1]).toMatch(/Fila 4: .*débito «ABC»/);
    expect(r.errors[2]).toMatch(/Fila 5: el movimiento «inventado»/);
  });

  it("un producto repetido con el mismo movimiento se queda con la última fila", () => {
    const r = parseAccountRows([HEAD, ["A", "1.1", "", "2.1", ""], ["A", "1.2", "", "2.1", ""]]);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].debit_account).toBe("1.2");
  });

  it("lee la columna opcional prorratea (si, no o vacío) y rechaza otros valores", () => {
    const r = parseAccountRows([
      [...HEAD, "Prorratea"],
      ["A", "1.1", "", "2.1", "", "SI"],
      ["B", "1.1", "", "2.1", "", "no"],
      ["C", "1.1", "", "2.1", "", ""],
      ["D", "1.1", "", "2.1", "", "tal vez"],
    ]);
    expect(r.rows.map((x) => x.prorratea)).toEqual([true, false, null]);
    expect(r.errors).toEqual(["Fila 5: prorratea «tal vez» debe ser si, no o vacío."]);
  });

  it("archivo vacío", () => {
    expect(parseAccountRows([[null, ""]]).errors).toEqual(["El archivo está vacío."]);
  });
});

describe("parseMovement", () => {
  it("reconoce nombres y claves", () => {
    expect(parseMovement("")).toBe("todos");
    expect(parseMovement("Descargo de bodega")).toBe("descargo");
    expect(parseMovement("COSECHA")).toBe("cosecha");
    expect(parseMovement("otro")).toBeNull();
  });
});

describe("accountsFor", () => {
  const list = [
    { product_code: "A", movement: "todos" as const, debit_account: "1" },
    { product_code: "A", movement: "siembra" as const, debit_account: "2" },
  ];
  it("prefiere la cuenta del movimiento y si no, la general", () => {
    expect(accountsFor(list, "A", "siembra")?.debit_account).toBe("2");
    expect(accountsFor(list, "A ", "descargo")?.debit_account).toBe("1");
    expect(accountsFor(list, "B", "todos")).toBeNull();
  });
});

describe("parseProrratea", () => {
  it("entiende si/no, casillas de Excel y vacío", () => {
    expect(parseProrratea("Sí")).toBe(true);
    expect(parseProrratea(true)).toBe(true);
    expect(parseProrratea("X")).toBe(true);
    expect(parseProrratea("NO")).toBe(false);
    expect(parseProrratea(0)).toBe(false);
    expect(parseProrratea(null)).toBeNull();
    expect(parseProrratea("quizá")).toBeUndefined();
  });
});
