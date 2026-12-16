// Firewall Lógico ERP: prohibición absoluta de registrar, sincronizar, consultar o anular
// en una BD ERP (ej. Conexión B / PL) un registro perteneciente a otra conexión (ej. Conexión A / AZ),
// y viceversa. Todo intento de cruce se aborta inmediatamente y queda auditado en public.erp_security_audit.

export type FirewallModule =
  | "inventario_erp"
  | "diarios_erp"
  | "centros_erp"
  | "bodega"
  | "cosechas"
  | "api_erp";

export type FirewallRpcClient = {
  rpc?: (fn: string, args?: Record<string, unknown>) => PromiseLike<{ data?: unknown; error?: unknown }>;
};

export type FirewallCheckInput = {
  db?: FirewallRpcClient | null;
  companyId: string;
  module: FirewallModule;
  action: string;
  entityType: string;
  entityId?: string | null;
  recordConnectionId: string | null | undefined;
  targetConnectionId: string | null | undefined;
  activeConnectionId?: string | null;
  details?: Record<string, unknown>;
};

export class ErpFirewallError extends Error {
  readonly code = "ERP_FIREWALL_VIOLATION";
  readonly module: FirewallModule;
  readonly action: string;
  readonly entityType: string;
  readonly entityId: string | null;
  readonly recordConnectionId: string | null;
  readonly targetConnectionId: string | null;
  readonly activeConnectionId: string | null;

  constructor(
    message: string,
    meta: {
      module: FirewallModule;
      action: string;
      entityType: string;
      entityId: string | null;
      recordConnectionId: string | null;
      targetConnectionId: string | null;
      activeConnectionId: string | null;
    },
  ) {
    super(message);
    this.name = "ErpFirewallError";
    this.module = meta.module;
    this.action = meta.action;
    this.entityType = meta.entityType;
    this.entityId = meta.entityId;
    this.recordConnectionId = meta.recordConnectionId;
    this.targetConnectionId = meta.targetConnectionId;
    this.activeConnectionId = meta.activeConnectionId;
  }
}

async function auditViolation(input: FirewallCheckInput, reason: string): Promise<void> {
  const payload = {
    p_company: input.companyId,
    p_module: input.module,
    p_action: input.action,
    p_entity_type: input.entityType,
    p_entity_id: input.entityId ?? null,
    p_record_conn: input.recordConnectionId ?? null,
    p_target_conn: input.targetConnectionId ?? null,
    p_active_conn: input.activeConnectionId ?? null,
    p_reason: reason,
    p_details: input.details ?? null,
  };
  console.error("[ERP_FIREWALL]", JSON.stringify({ ...payload, at: new Date().toISOString() }));
  if (typeof input.db?.rpc === "function") {
    try {
      await input.db.rpc("log_erp_firewall_violation", payload);
    } catch {
      // Nunca ocultar el bloqueo del firewall si falla el registro en bitácora.
    }
  }
}

/**
 * Verifica que el registro y el destino ERP (y opcionalmente la sesión activa) pertenezcan
 * exactamente a la misma conexión. Si existe cualquier discrepancia, registra el intento
 * en `erp_security_audit` y lanza `ErpFirewallError`.
 */
export async function assertConnectionMatch(input: FirewallCheckInput): Promise<void> {
  const rec = input.recordConnectionId?.trim() || null;
  const tgt = input.targetConnectionId?.trim() || null;
  const act = input.activeConnectionId?.trim() || null;

  let reason: string | null = null;
  if (!rec || !tgt) {
    reason = !rec
      ? "Firewall ERP: el registro no tiene conexión asignada y no puede enviarse al ERP."
      : "Firewall ERP: no existe conexión ERP destino definida para esta operación.";
  } else if (rec !== tgt) {
    reason = "Firewall ERP: cruce de conexión bloqueado. El registro pertenece a una conexión distinta del destino ERP.";
  } else if (act && (act !== rec || act !== tgt)) {
    reason = "Firewall ERP: cruce de conexión bloqueado. La sesión activa no coincide con la conexión del registro.";
  }

  if (!reason) return;

  await auditViolation(input, reason);
  throw new ErpFirewallError(reason, {
    module: input.module,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId ?? null,
    recordConnectionId: rec,
    targetConnectionId: tgt,
    activeConnectionId: act,
  });
}

/**
 * Verifica un lote completo de registros antes de enviar al ERP: si un solo registro
 * pertenece a otra conexión (o no tiene conexión), bloquea todo el lote y audita el intento.
 */
export async function assertBatchConnectionMatch(
  base: Omit<FirewallCheckInput, "entityId" | "recordConnectionId">,
  records: { id?: string | null; connection_id?: string | null }[],
): Promise<void> {
  if (records.length === 0) return;
  const tgt = base.targetConnectionId?.trim() || null;
  const act = base.activeConnectionId?.trim() || null;

  for (const r of records) {
    const rec = r.connection_id?.trim() || null;
    if (!rec || !tgt || rec !== tgt || (act && act !== rec)) {
      await assertConnectionMatch({
        ...base,
        entityId: r.id ?? null,
        recordConnectionId: rec,
        details: { ...(base.details ?? {}), batchSize: records.length },
      });
    }
  }
}

export function isErpFirewallError(e: unknown): e is ErpFirewallError {
  return e instanceof ErpFirewallError || (typeof e === "object" && e !== null && (e as { code?: unknown }).code === "ERP_FIREWALL_VIOLATION");
}
