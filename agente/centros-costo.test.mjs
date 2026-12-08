// Centros de costo hacia el ERP (saeccosn): validación del pedido y lógica de alta con un cliente simulado.
import { describe, expect, it } from "vitest";
import { CC_EXISTENTES_SQL, CC_INSERT_SQL, CC_LOCK_SQL, CC_ORDEN_SQL, centrosCosto, centrosParams, mismoNombre } from "./centros-costo.mjs";

const fila = (codigo, padre, nombre, nivel, inicio = null) => ({ codigo, padre, nombre, nivel, movimiento: nivel === 5 ? 1 : 0, inicio, usuario: "1712514080" });
const FILAS = [
  fila("1.12.001.2612.30", "1.12.001.2612.", "CAM 12. PISCINA 01. ENGORDE", 5, "2026-12-08"),
  fila("1.12.", "1.", "CAMARONERA 12", 2),
  fila("1.12.001.", "1.12.", "CAM 12. PISCINA 01", 3),
  fila("1.12.001.2612.", "1.12.001.", "CAM 12. PISCINA 01. CORRIDA 08-12-2026", 4, "2026-12-08"),
  fila("1.22.", "1.", "CAMARONERA 22", 2),
  fila("1.99.001.", "1.99.", "CAM 99. PISCINA 01", 3),
];

/** pg.Client simulado: guarda cada consulta y responde con el ERP de ejemplo. */
function fakeClient(existentes, { maxOrden = 44, fallaInsert = null } = {}) {
  const log = [];
  return {
    log,
    async query(sql, values) {
      log.push({ sql, values });
      if (sql === CC_EXISTENTES_SQL) return { rows: existentes.filter((e) => values[1].includes(e.codigo)) };
      if (sql === CC_ORDEN_SQL) return { rows: [{ orden: String(maxOrden) }] };
      if (sql === CC_INSERT_SQL && fallaInsert) throw Object.assign(new Error("permission denied for table saeccosn"), { code: fallaInsert });
      return { rows: [] };
    },
  };
}
const ERP = [{ codigo: "1.", nombre: "CAMARONERAS", padre: "1." }, { codigo: "1.22.", nombre: "CAMARONERA VIEJA", padre: "1." }];

describe("centrosParams", () => {
  it("acepta el pedido, lo ordena de padre a hijo y convierte empresa y sucursal", () => {
    const p = centrosParams({ empresa: "1", sucursal: "1", modo: "activo", filas: FILAS });
    expect(typeof p).toBe("object");
    expect(p.empresa).toBe(1);
    expect(p.filas.map((f) => f.codigo)).toEqual(["1.12.", "1.22.", "1.12.001.", "1.99.001.", "1.12.001.2612.", "1.12.001.2612.30"]);
  });
  it("rechaza datos que no respetan las reglas del ERP", () => {
    const base = { empresa: 1, sucursal: 1, modo: "activo" };
    expect(centrosParams({ ...base, modo: "borrar", filas: FILAS })).toMatch(/modo/);
    expect(centrosParams({ ...base, empresa: "", filas: FILAS })).toMatch(/empresa/);
    expect(centrosParams({ ...base, filas: [] })).toMatch(/No hay/);
    expect(centrosParams({ ...base, filas: [fila("1.12", "1.", "X", 2)] })).toMatch(/punto final/);
    expect(centrosParams({ ...base, filas: [fila("1.12.001.2612.30.", "1.12.001.2612.", "X", 5)] })).toMatch(/punto final/);
    expect(centrosParams({ ...base, filas: [{ ...fila("1.12.", "1.", "X", 2), movimiento: 1 }] })).toMatch(/nivel 5/);
    expect(centrosParams({ ...base, filas: [fila("1.12.", "1.13.", "X", 2)] })).toMatch(/Padre/);
    expect(centrosParams({ ...base, filas: [fila("1.12.'; drop table x; --", "1.", "X", 2)] })).toMatch(/Código no válido/);
    expect(centrosParams({ ...base, filas: [fila("1.12.", "1.", "N".repeat(81), 2)] })).toMatch(/80/);
    expect(centrosParams({ ...base, filas: [fila("1.12.", "1.", "X", 2), fila("1.12.", "1.", "X", 2)] })).toMatch(/repetidos/);
    expect(centrosParams({ ...base, filas: [{ ...fila("1.12.", "1.", "X", 2), usuario: "12345678901" }] })).toMatch(/Usuario/);
  });
});

describe("centrosCosto", () => {
  it("vista previa: solo lectura, sin INSERT, y dice qué se crearía", async () => {
    const c = fakeClient(ERP);
    const r = await centrosCosto(c, centrosParams({ empresa: 1, sucursal: 1, modo: "vista_previa", filas: FILAS }));
    expect(c.log[0].sql).toBe("BEGIN READ ONLY");
    expect(c.log.at(-1).sql).toBe("ROLLBACK");
    expect(c.log.some((q) => q.sql === CC_INSERT_SQL || q.sql === CC_LOCK_SQL)).toBe(false);
    expect(r.ok).toBe(true);
    expect(Object.fromEntries(r.resultados.map((x) => [x.codigo, x.estado]))).toEqual({
      "1.12.": "se_crearia", "1.22.": "conflicto", "1.12.001.": "se_crearia", "1.99.001.": "error",
      "1.12.001.2612.": "se_crearia", "1.12.001.2612.30": "se_crearia",
    });
    expect(r.resultados.find((x) => x.codigo === "1.99.001.").mensaje).toMatch(/padre 1\.99\./);
    expect(r.resultados.find((x) => x.codigo === "1.22.").mensaje).toMatch(/CAMARONERA VIEJA/);
  });
  it("activo: INSERT en orden con el correlativo siguiente y COMMIT", async () => {
    const c = fakeClient(ERP);
    const r = await centrosCosto(c, centrosParams({ empresa: 1, sucursal: 1, modo: "activo", filas: FILAS }));
    expect(c.log[0].sql).toBe("BEGIN");
    expect(c.log[1].sql).toBe(CC_LOCK_SQL);
    expect(c.log.at(-1).sql).toBe("COMMIT");
    const inserts = c.log.filter((q) => q.sql === CC_INSERT_SQL).map((q) => q.values);
    expect(inserts).toEqual([
      ["1.12.", 1, "CAMARONERA 12", 1, null, "1.", 45, "2", 0, "1712514080"],
      ["1.12.001.", 1, "CAM 12. PISCINA 01", 1, null, "1.12.", 46, "3", 0, "1712514080"],
      ["1.12.001.2612.", 1, "CAM 12. PISCINA 01. CORRIDA 08-12-2026", 1, "2026-12-08", "1.12.001.", 47, "4", 0, "1712514080"],
      ["1.12.001.2612.30", 1, "CAM 12. PISCINA 01. ENGORDE", 1, "2026-12-08", "1.12.001.2612.", 48, "5", 1, "1712514080"],
    ]);
    expect(r.resultados.filter((x) => x.estado === "enviado").map((x) => x.orden)).toEqual([45, 46, 47, 48]);
  });
  it("lo que ya existe con el mismo nombre y padre queda como «ya estaba», sin tocarlo", async () => {
    const c = fakeClient([...ERP, { codigo: "1.12.", nombre: " camaronera  12 ", padre: "1." }]);
    const r = await centrosCosto(c, centrosParams({ empresa: 1, sucursal: 1, modo: "activo", filas: FILAS.slice(1, 2) }));
    expect(r.resultados).toEqual([{ codigo: "1.12.", estado: "existia", mensaje: "Ya estaba en el ERP", orden: null }]);
    expect(c.log.some((q) => q.sql === CC_INSERT_SQL)).toBe(false);
  });
  it("si el ERP rechaza el INSERT, deshace todo y devuelve el código del error", async () => {
    const c = fakeClient(ERP, { fallaInsert: "42501" });
    const r = await centrosCosto(c, centrosParams({ empresa: 1, sucursal: 1, modo: "activo", filas: FILAS }));
    expect(r).toEqual({ ok: false, code: "42501", message: "permission denied for table saeccosn" });
    expect(c.log.at(-1).sql).toBe("ROLLBACK");
  });
  it("las consultas son fijas: solo leen o insertan en saeccosn", () => {
    for (const sql of [CC_EXISTENTES_SQL, CC_ORDEN_SQL, CC_INSERT_SQL]) {
      expect(sql).toMatch(/public\.saeccosn/);
      expect(sql).not.toMatch(/\b(UPDATE|DELETE|DROP|ALTER|TRUNCATE)\b/i);
    }
    expect(mismoNombre("Cam 12.  Piscina 01", "CAM 12. PISCINA 01")).toBe(true);
  });
});
