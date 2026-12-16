import { describe, expect, it, vi } from "vitest";
import { assertBatchConnectionMatch, assertConnectionMatch, ErpFirewallError, isErpFirewallError } from "./erp-firewall";

const CONN_AZ = "89011bd2-c262-4290-af57-da39b908a3b8";
const CONN_PL = "b4cdb5c2-365b-463a-bfda-ca584797961f";
const COMP = "5a950ece-a55c-426f-8a6c-9754d630b8a0";

describe("Firewall Lógico ERP (lib/erp-firewall)", () => {
  it("permite continuar cuando registro, destino y sesión coinciden en la misma conexión", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: "audit-1", error: null });
    await expect(
      assertConnectionMatch({
        db: { rpc },
        companyId: COMP,
        module: "inventario_erp",
        action: "sendEgreso",
        entityType: "erp_inventory_sync",
        entityId: "11111111-1111-1111-1111-111111111111",
        recordConnectionId: CONN_AZ,
        targetConnectionId: CONN_AZ,
        activeConnectionId: CONN_AZ,
      }),
    ).resolves.toBeUndefined();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("bloquea y audita un registro de AZ enviado hacia destino PL", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: "audit-2", error: null });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(
        assertConnectionMatch({
          db: { rpc },
          companyId: COMP,
          module: "inventario_erp",
          action: "sendEgreso",
          entityType: "erp_inventory_sync",
          entityId: "22222222-2222-2222-2222-222222222222",
          recordConnectionId: CONN_AZ,
          targetConnectionId: CONN_PL,
          activeConnectionId: CONN_PL,
        }),
      ).rejects.toThrow(ErpFirewallError);

      expect(rpc).toHaveBeenCalledTimes(1);
      expect(rpc).toHaveBeenCalledWith(
        "log_erp_firewall_violation",
        expect.objectContaining({
          p_company: COMP,
          p_module: "inventario_erp",
          p_action: "sendEgreso",
          p_record_conn: CONN_AZ,
          p_target_conn: CONN_PL,
          p_active_conn: CONN_PL,
        }),
      );
    } finally {
      errSpy.mockRestore();
    }
  });

  it("bloquea cuando la sesión activa no coincide con la conexión del registro", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: "audit-3", error: null });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      let caught: unknown;
      try {
        await assertConnectionMatch({
          db: { rpc },
          companyId: COMP,
          module: "diarios_erp",
          action: "sendJournal",
          entityType: "accounting_entries",
          recordConnectionId: CONN_AZ,
          targetConnectionId: CONN_AZ,
          activeConnectionId: CONN_PL,
        });
      } catch (e) {
        caught = e;
      }
      expect(isErpFirewallError(caught)).toBe(true);
      expect((caught as ErpFirewallError).message).toMatch(/sesión activa/i);
      expect(rpc).toHaveBeenCalledTimes(1);
    } finally {
      errSpy.mockRestore();
    }
  });

  it("bloquea cuando falta la conexión del registro o del destino", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(
        assertConnectionMatch({
          companyId: COMP,
          module: "bodega",
          action: "loadWarehouseStock",
          entityType: "warehouses",
          recordConnectionId: null,
          targetConnectionId: CONN_AZ,
        }),
      ).rejects.toThrow(/no tiene conexión asignada/i);

      await expect(
        assertConnectionMatch({
          companyId: COMP,
          module: "bodega",
          action: "loadWarehouseStock",
          entityType: "warehouses",
          recordConnectionId: CONN_AZ,
          targetConnectionId: null,
        }),
      ).rejects.toThrow(/destino definida/i);
    } finally {
      errSpy.mockRestore();
    }
  });

  it("bloquea todo un lote si al menos un registro pertenece a otra conexión", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: "audit-4", error: null });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(
        assertBatchConnectionMatch(
          {
            db: { rpc },
            companyId: COMP,
            module: "centros_erp",
            action: "syncCostCenters",
            entityType: "erp_cost_center_sync",
            targetConnectionId: CONN_PL,
            activeConnectionId: CONN_PL,
          },
          [
            { id: "a", connection_id: CONN_PL },
            { id: "b", connection_id: CONN_AZ },
          ],
        ),
      ).rejects.toThrow(ErpFirewallError);
      expect(rpc).toHaveBeenCalledWith(
        "log_erp_firewall_violation",
        expect.objectContaining({
          p_entity_id: "b",
          p_record_conn: CONN_AZ,
          p_target_conn: CONN_PL,
        }),
      );
    } finally {
      errSpy.mockRestore();
    }
  });
});
