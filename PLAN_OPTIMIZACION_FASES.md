# Plan de Trabajo por Fases — Optimización y Endurecimiento de Acuimachala

**Basado en:** `AUDITORIA_TECNICA_COMPLETA.md` (2026-12-15)  
**Rama base:** `acuimachala/main` (`5dfa5c8`)  
**Regla de oro:** **Cero cambios en la lógica de negocio** (costeo por corrida, prorrateo único al activo biológico, absorción de CIF en cosechas `005`, Valor Razonable NIC 41 y Cuadre de producción). Cada fase se ejecuta en su propia rama/PR limpia sobre `acuimachala/main`, con pruebas en Vitest y SQL ejecutadas **antes y después** de cada cambio.

---

## Mapa de Fases

```mermaid
flowchart LR
  P1["Fase 1\nSeguridad BD + Middleware + Vitest\n(PR #1 · Crítico)"] --> P2["Fase 2\nÍndices + RLS + accounting_rebuild\n(PR #2 · Alto)"]
  P2 --> P3["Fase 3\nAppLayout + Streaming + Error Boundaries\n(PR #3 · Alto)"]
  P3 --> P4["Fase 4\nBundle /registrar + SW + Excel + Tipos\n(PR #4 · Medio)"]
```

| Fase | Enfoque | Hallazgos cubiertos | Rama propuesta | Riesgo de regresión | Estado |
| :---: | --- | --- | --- | :---: | :---: |
| **1** | Seguridad RPC `anon`, `middleware.ts` y fix Vitest Windows | `DB-01`, `DB-06`, `DB-08`, `INF-01`, `INF-02`, `QA-01` | `fix/fase1-seguridad-middleware` | Bajo | Completada |
| **2** | Índices PostgreSQL, políticas RLS y `accounting_rebuild` | `DB-02`, `DB-03`, `DB-04`, `DB-05`, `DB-07` | `perf/fase2-bd-indices-rls` | Bajo | Completada |
| **3** | Rendimiento SSR (`AppLayout`, Streaming, Prefetch) y Error Boundaries | `FE-01`, `FE-02`, `FE-04`, `FE-05` | `perf/fase3-frontend-ssr` | Bajo | Completada |
| **4** | Bundle `/registrar`, Service Worker automático, Excel `maxDuration` y tipado | `FE-03`, `FE-06`, `INF-03`, `QA-02` | `perf/fase4-pwa-bundle-tipos` | Bajo-Medio | Completada |

---

## Fase 1 — Seguridad Crítica en Base de Datos, Middleware y Suite Vitest 100% Verde

**Objetivo:** Cerrar las brechas críticas de seguridad y errores reales en producción antes de tocar rendimiento.

### Tareas concretas
1. **Corregir fallo multiplataforma en Vitest (`QA-01`)**:
   - Archivo: `agente/agente.test.mjs:374` — convertir la ruta absoluta a `pathToFileURL(file).href` antes de pasarla a `import(...)`.
2. **Blindar `middleware.ts` contra `refresh_token_not_found` y excluir `/api/erp/*` (`INF-01`, `INF-02`)**:
   - Escribir primero `middleware.test.ts` (pruebas unitarias con mock de `@supabase/ssr`).
   - Envolver `supabase.auth.getClaims()` en manejo seguro de error (`refresh_token_not_found` → limpiar cookies `sb-*` y tratar como sin sesión, sin lanzar 500 en Vercel).
   - Excluir `api/erp/` del `matcher` en `middleware.ts:56`.
3. **Endurecimiento de funciones `SECURITY DEFINER` y `search_path` (`DB-01`, `DB-06`)**:
   - Crear y aplicar migración `supabase/migrations/0063_hardening_rpc_search_path.sql`:
     - `REVOKE EXECUTE ON FUNCTION ... FROM public, anon` sobre todas las funciones `SECURITY DEFINER` internas y administrativas (incluyendo las 3 de escritura sin validación de sesión: `cost_ensure_farm_service`, `cost_seed_categories`, `cost_juvenile_element`), manteniendo `GRANT EXECUTE TO anon` **únicamente** en `registro_erp_conexion`, `registro_erp_guardar` y los RPCs `erp_*` que autentican por `key_hash`.
     - Fijar `ALTER FUNCTION ... SET search_path = public` en las 18 funciones mutables.
   - Agregar `supabase/tests/security_hardening_test.sql`.
4. **Checklist manual en Supabase Dashboard (`DB-08`)**:
   - Activar *Leaked Password Protection* en Authentication → Attack Protection.

### Criterio de cierre de Fase 1
- `npx vitest run` → **100% en verde (`36/36` suites, 0 fallos en Windows)**.
- `npx tsc --noEmit` → **0 errores**.
- `supabase_mcp:get_advisors(security)` → **0 alertas** de `function_search_path_mutable` y reducción de `anon_security_definer_function_executable` únicamente a los endpoints públicos diseñados con token/API key.
- PR mergeado a `acuimachala/main` y validado en Vercel sin errores en `/middleware`.

---

## Fase 2 — Rendimiento de PostgreSQL: Índices, Políticas RLS y `accounting_rebuild`

**Objetivo:** Eliminar los 65k+ `seq_scan` en `cost_centers`, resolver las 54 alertas `WARN` del Performance Advisor y prevenir futuros timeouts al reconstruir diarios.

### Tareas concretas
1. **Migración `supabase/migrations/0068_indices_rls_performance.sql` (`DB-02`, `DB-03`, `DB-04`, `DB-07`)**:
   - Índice `text_pattern_ops` en `cost_centers (company_id, path text_pattern_ops)` para acelerar `LIKE k.path || '.%'` en `corrida_saldos`, `cuadre_corridas`, `cuadre_libro`, `cycles_ledger_cost` y `farm_cif_saldos`.
   - Índices cubridores en FKs críticas: `accounting_entry_lines(entry_id)`, `accounting_entry_lines(company_id)`, `cost_centers(cycle_id)`, `cost_centers(parent_id)`, `cost_centers(farm_id)`, `cost_movements(cost_center_id)`, `cost_movements(cost_element_id)`, `harvest_cost_lines(center_id)`, `bio_transfer_lines(origin_cycle_id, dest_cycle_id)`.
   - Optimizar las 4 políticas `auth_rls_initplan` (`feedings_modify`, `samplings_modify`, `water_modify`, `platform_admins_self`) reemplazando `auth.uid()` por `(select auth.uid())`.
   - Dividir las políticas `FOR ALL` en `FOR INSERT`, `FOR UPDATE`, `FOR DELETE` en las 10 tablas con `multiple_permissive_policies` (`cycles`, `farms`, `ponds`, `memberships`, `warehouses`, `product_accounts`, `inventory_settings`, `cost_categories`, `growth_reference`, `suppliers`) para que cada `SELECT` evalúe una sola política.
2. **Acotar `accounting_rebuild` (`DB-05`)**:
   - Agregar filtro opcional `p_source text default null` (o evitar recorrer meses cerrados/exportados) en `accounting_rebuild`, y actualizar las llamadas desde `saveIngErp`, `saveHarvestAccounts`, `saveProrrateoAccount`, `saveTransferAccounts` y `saveVrAccounts` para reconstruir únicamente el tipo de diario afectado.

### Criterio de cierre de Fase 2
- `supabase_mcp:get_advisors(performance)` → **0 alertas `WARN`** (`auth_rls_initplan = 0`, `multiple_permissive_policies = 0`).
- `EXPLAIN` sobre `cost_centers` con `LIKE path || '.%'` usando Index Scan.
- Pruebas Vitest contables (`costos`, `cuadre`, `bodega`, `diarios`, `valor-razonable`) 100% en verde y **Cuadre de producción** en `0 diferencias · 0 avisos`.

---

## Fase 3 — Rendimiento Frontend, SSR Streaming y Resiliencia UX

**Objetivo:** Bajar el tiempo de respuesta del servidor (`cfReqDur`: 574–853 ms → objetivo `< 450 ms`), eliminar prefetches abortados y proteger la app con Error Boundaries.

### Tareas concretas
1. **Pruebas previas (`QA-03`)**:
   - Crear `lib/acciones-data.test.ts` validando `loadPendingCounts` (incluyendo exclusión de `voided_at != null`).
2. **Consolidar consultas de `AppLayout` en `requireCompany()` (`FE-02`)**:
   - Incluir `explain_mode, water_lab, harvest_target_g` en `companies(...)` y `usuario_erp, nombres, apellidos` en `memberships` dentro de `loadCompany()` (`lib/data.ts`, con fallback seguro si faltase alguna columna).
   - Eliminar las 3 consultas redundantes de `app/(app)/layout.tsx:15-19` y la consulta duplicada en `app/(app)/page.tsx:42`.
   - Crear RPC `pending_action_counts(cid uuid, d date)` (migración `0069_pending_action_counts.sql`) que reemplace las 4 consultas en cascada de `loadPendingCounts` por 1 sola llamada (con filtro `voided_at is null` corregido y fallback automático).
3. **Reactivar HTML Streaming y controlar prefetches (`FE-01`, `FE-05`)**:
   - Cambiar `htmlLimitedBots: /.*/` en `next.config.ts:12` a bots reales (`/Googlebot|Lighthouse|bingbot|facebookexternalhit|Twitterbot/i`).
   - Agregar `prefetch={false}` en `<Link>` dentro de tablas extensas (`DescargosReport.tsx`, `DiariosLista.tsx`, `cuadre/page.tsx`).
4. **Error Boundaries y Not Found (`FE-04`)**:
   - Crear `app/(app)/error.tsx`, `app/global-error.tsx` y `app/not-found.tsx` con el diseño nativo del sistema y botón de recuperación.

### Criterio de cierre de Fase 3
- `npx vitest run` y `npx tsc --noEmit` 100% en verde.
- Re-medición real en el navegador integrado sobre `/`, `/bodega`, `/costos/cuadre` y `/diarios` verificando menor `cfReqDur`, ausencia de tormentas `_rsc` en `/bodega` y 0 errores de consola.

---

## Fase 4 — Optimización Móvil (`/registrar`), PWA Automática, Exportaciones Excel y Tipado

**Objetivo:** Reducir drásticamente el JS descargado en campo, eliminar riesgos de caché obsoleto en despliegues y fortalecer tipado/timeouts.

### Tareas concretas
1. **Reducir bundle de `/registrar` (`185 kB` → `< 130 kB`) (`FE-03`)**:
   - Ampliar `lib/offline-queue.test.ts` antes de refactorizar.
   - Cargar `@/lib/supabase/browser` de forma diferida (`await import("@/lib/supabase/browser")`) dentro de `RegistrarClient.tsx` solo al sincronizar o enviar registros.
2. **Automatizar versionado de caché del Service Worker (`FE-06`)**:
   - Servir `/sw.js` con versión derivada de `VERCEL_GIT_COMMIT_SHA` (vía Route Handler `app/sw.js/route.ts` con `Cache-Control: no-cache, no-store, must-revalidate` o script de prebuild) para que cada deploy en Vercel invalide automáticamente cachés antiguos sin riesgo de deployment skew.
3. **Asegurar timeouts en exportaciones Excel (`INF-03`)**:
   - Agregar `export const maxDuration = 60;` en las 7 rutas `app/(app)/**/excel/route.ts` y `app/(app)/exportar/route.ts`.
4. **Tipado estricto en mapeadores críticos (`QA-02`)**:
   - Reemplazar los `any` en `lib/export.ts`, `lib/acciones-data.ts` y `lib/data.ts` por interfaces tipadas (reduciendo los 32 `any` actuales a `< 5`).

### Criterio de cierre de Fase 4
- Build de producción en Vercel mostrando `/registrar` con `First Load JS < 130 kB`.
- Prueba en navegador real de `/registrar` verificando carga más rápida (`load < 1.1 s`) y funcionamiento intacto.
- `npm run typecheck` y `npm run test` 100% en verde.

---

## Registro de Avance (se actualizará al cerrar cada fase)

| Fase | PR / Commit | Fecha cierre | Resultado de verificación |
| :---: | --- | :---: | --- |
| **Fase 1** | `fix/fase1-seguridad-middleware` | 2026-12-15 | 36/36 suites Vitest (388/388), `tsc` 0 errores, migración `0063` aplicada (`mutable_search_path: 18→0`, `anon_secdef: 56→8`) |
| **Fase 2** | `perf/fase2-bd-indices-rls` | 2026-12-15 | 36/36 suites Vitest (389/389), `tsc` 0 errores, migración `0068` aplicada (`WARN` Performance Advisor: `54→0`, `unindexed_fks: 84→59`, 7 RPCs `cost_centers` con `Index Cond`, `accounting_rebuild` acotado por `p_sources`) |
| **Fase 3** | `perf/fase3-frontend-ssr` | 2026-12-15 | 37/37 suites Vitest (392/392), `tsc` 0 errores, migración `0069` aplicada (`pending_action_counts`), `AppLayout` e Inicio consolidados en `requireCompany()`, HTML Streaming activo, `prefetch={false}` en tablas extensas y Error Boundaries (`error.tsx`, `global-error.tsx`, `not-found.tsx`) |
| **Fase 4** | `perf/fase4-pwa-bundle-tipos` | 2026-12-15 | 38/38 suites Vitest (396/396), `tsc` 0 errores, `supabaseBrowser` diferido en `/registrar`, `/sw.js` dinámico con `VERCEL_GIT_COMMIT_SHA`, `maxDuration = 60` en las 7 rutas Excel y 0 `any` en `lib/export.ts`, `lib/acciones-data.ts` y `lib/data.ts` |
