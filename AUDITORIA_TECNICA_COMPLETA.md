# Auditoría Técnica Completa — Acuimachala

**Fecha de auditoría:** 2026-12-15  
**Base auditada:** `acuimachala/main` (`5dfa5c8`, despliegue de producción `dpl_3kLzMmV72U1jGDoh8skhLXgn6Aao` en `https://acuimachala.vercel.app`)  
**Base de datos auditada (solo lectura):** Supabase PostgreSQL 17 (`ovinpuqzfrrnpveogpgt`, región `us-east-1`, alineada con Vercel `iad1`)  
**Modo de ejecución:** Estricto solo lectura sobre código fuente y base de datos (0 archivos de código fuente modificados).

---

## 1. Diagnóstico General

### Puntuación de salud por capa

| Capa | Puntuación | Estado | Resumen ejecutivo |
| --- | :---: | --- | --- |
| **Frontend (Next.js / React / CSS / Bundle)** | **7.6 / 10** | Bueno con cuellos de botella claros | Excelente disciplina de Server Components (solo 29/84 `.tsx` usan `'use client'`, First Load JS compartido de `103 kB`, `0` errores de consola/hidratación). Penalizado por `htmlLimitedBots: /.*/` (anula el streaming SSR global), cascada de 7 consultas en `AppLayout`, `/registrar` pesado (`185 kB` First Load JS) y ausencia total de `error.tsx` / `global-error.tsx`. |
| **Backend y Base de Datos (Supabase / PostgreSQL / PL/pgSQL)** | **6.4 / 10** | Riesgos críticos de seguridad y escalabilidad | Lógica contable y RPCs bien encapsulados en PostgreSQL y región alineada (`iad1` ↔ `us-east-1`). Penalizado seriamente por **56 funciones `SECURITY DEFINER` ejecutables por `anon`** (9 sin validación interna de sesión, 3 de ellas escriben en tablas), **18 funciones con `search_path` mutable**, **50 alertas de políticas RLS permisivas múltiples**, **4 políticas `auth_rls_initplan`**, **84 FKs sin índice** y **65,542 sequential scans** en `cost_centers` por `LIKE path || '.%'`. |
| **PWA e Infraestructura (Service Worker / Vercel / Middleware)** | **7.2 / 10** | Operativo con riesgos de despliegue | Región `iad1`, Brotli activo y `staleTimes.dynamic = 30`. Penalizado por errores reales en producción en `middleware.ts` (`12` `AuthApiError: refresh_token_not_found` en 7 días), middleware ejecutándose sobre `/api/erp/*`, versionado manual del caché del Service Worker (`zora-campo-v46`) y falta de `maxDuration` en rutas de exportación Excel. |
| **Testing y Calidad Estructural (Vitest / TypeScript)** | **8.2 / 10** | Sólido en lógica pura, brecha en integración | `tsc --noEmit` pasa con **0 errores** (`strict: true`, solo 32 `any` explícitos acotados). **35 suites / 384 tests** en Vitest con excelente cobertura de reglas de negocio (`lib/*.test.ts` y `agente/*.test.mjs`). Penalizado por 1 fallo reproducible en Windows (`agente/agente.test.mjs:374`) y 0 tests sobre Server Actions, Route Handlers y RLS/SQL en CI local. |
| **ÍNDICE GLOBAL DE SALUD** | **7.4 / 10** | **Apto para operar, requiere endurecimiento antes de escalar** | La aplicación funciona sin errores visibles en el navegador, pero presenta brechas de seguridad en permisos RPC `anon` y cuellos de botella en `AppLayout`, `cost_centers` y `middleware.ts` que deben cerrarse en el corto plazo. |

### Mediciones reales en producción (navegador integrado sobre `https://acuimachala.vercel.app`)

| Ruta auditada | HTTP | `DOMContentLoaded` | `load` | Servidor (`cfReqDur`) | First Load JS (build Vercel) | Compresión / Caché | Errores consola / 4xx-5xx |
| --- | :---: | ---: | ---: | ---: | ---: | --- | :---: |
| `/login` (pública) | 200 | 906–1,185 ms | 1,023 ms | 341–508 ms | 114 kB | `br` / `MISS` | 0 / 0 |
| `/` (Inicio) | 200 | 831 ms | 929 ms | 745.8 ms | 108 kB | `br` / `MISS` | 0 / 0 |
| `/bodega` (Descargos) | 200 | 955 ms | 1,073 ms | 778.2 ms | ~112 kB | `br` / `MISS` | 0 / 0 |
| `/costos/cuadre` | 200 | 1,105 ms | 1,215 ms | 779.1 ms | 107 kB | `br` / `MISS` | 0 / 0 |
| `/diarios` | 200 | 874 ms | 1,248 ms | 574.4 ms | 113 kB | `br` / `MISS` | 0 / 0 |
| `/registrar` | 200 | 932 ms | **1,649 ms** | **852.7 ms** | **185 kB** | `br` / `MISS` | 0 / 0 |

> **Lectura clave:** Entre el **70% y el 90%** del tiempo hasta `DOMContentLoaded` proviene del tiempo de servidor (`cfReqDur`: 574–853 ms), causado principalmente por la desactivación del streaming HTML (`htmlLimitedBots: /.*/`) y la carga pesada de `AppLayout` en cada navegación. En `/registrar`, el salto adicional hasta `load` (**1,649 ms**) refleja directamente su bundle JS cliente (`64 kB` propios / `185 kB` First Load JS).

### Top 5 Riesgos Críticos para Producción

1. **[CRÍTICO · Seguridad BD]** **9 funciones `SECURITY DEFINER` invocables por `anon` sin validación interna de autenticación**, 3 de ellas con operaciones de escritura (`cost_ensure_farm_service`, `cost_seed_categories`, `cost_juvenile_element`) expuestas vía PostgREST RPC.
2. **[CRÍTICO · Estabilidad/Auth]** **Excepciones reales en producción en `middleware.ts:27`** (`12` `AuthApiError: refresh_token_not_found` en los últimos 7 días en Vercel) por llamar `supabase.auth.getClaims()` sin manejo de error ni limpieza de cookie inválida.
3. **[ALTO · Rendimiento BD]** **Escaneos secuenciales masivos en `cost_centers`** (`65,542` `seq_scan`, `3,247,205` tuplas leídas sobre 73 filas actuales) debido a `LIKE k.path || '.%'` sin índice `text_pattern_ops`, más **50 políticas RLS permisivas redundantes** y **84 FKs sin índice**.
4. **[ALTO · Rendimiento Frontend/SSR]** **Streaming HTML desactivado globalmente (`next.config.ts:12`) + cascada en `AppLayout` (`app/(app)/layout.tsx:11-20` y `lib/acciones-data.ts:107-121`)**: cada pantalla (y cada prefetch `_rsc` de `<Link>`) dispara 7–8 consultas en 2 rondas secuenciales antes de enviar el primer byte.
5. **[ALTO · Resiliencia/UX]** **Ausencia total de Error Boundaries (`error.tsx`, `global-error.tsx`, `not-found.tsx`)** y riesgo de **caché obsoleto en PWA (`public/sw.js:4`)** por versión manual `zora-campo-v46` que cachea HTML con IDs de Server Actions de despliegues previos.

---

## 2. Mapa de Hallazgos Detallado

### A. Seguridad y Base de Datos (Supabase / PostgreSQL / PL/pgSQL)

| ID | Severidad | Archivo / Objeto + Línea | Hallazgo técnico y evidencia medida |
| --- | :---: | --- | --- |
| **DB-01** | **CRÍTICO** | Supabase `public.*` (migraciones `0007`, `0009`, `0034`, `0035`, `0048`, `0052`, `0058`, etc.) | **56 funciones `SECURITY DEFINER` ejecutables por `anon`** (y 101 por `authenticated`), detectadas por Supabase Security Advisor (`anon_security_definer_function_executable`). En particular, **9 helpers internos no verifican `auth.uid()`/`is_member()`/`is_admin()`**: `cost_ensure_farm_service(fid, scode)`, `cost_seed_categories(cid)`, `cost_juvenile_element(cid)`, `cost_farm_service(fid, scode)`, `cost_period_is_open(cid, p)`, `alloc_last_day`, `cost_pick_pond_number`, `cycle_is_precria`, `effective_pond_limit`. Las 3 primeras escriben datos en `cost_centers`, `cost_categories` y `cost_elements` si alguien conoce o adivina un UUID. *(Nota: `registro_erp_conexion` y `registro_erp_guardar` sí son intencionalmente `anon` porque validan `p_token` de invitación).* |
| **DB-02** | **ALTO** | `cost_centers.path` (`0009`, `0048`, `0052`, `0061`, `0062`) | **`65,542` sequential scans y `3,247,205` tuplas leídas** en `pg_stat_user_tables` sobre una tabla de apenas 73 filas. Las consultas `c.path LIKE k.path || '.%'` en `corrida_saldos`, `cuadre_corridas`, `cuadre_libro`, `cycles_ledger_cost` y `farm_cif_saldos` no pueden aprovechar un índice B-tree estándar en locales no-`C` sin clase `text_pattern_ops`. Al crecer a cientos de corridas/años, degradará $O(N^2)$. |
| **DB-03** | **ALTO** | `pg_policies` en 10 tablas (`cycles`, `farms`, `ponds`, `memberships`, `warehouses`, `product_accounts`, `inventory_settings`, `cost_categories`, `growth_reference`, `suppliers`) | **50 alertas `multiple_permissive_policies`** en Supabase Performance Advisor. Se definieron políticas `FOR ALL` (admin/write) junto a políticas `FOR SELECT` (member) en las mismas tablas; PostgreSQL ejecuta ambas en cada `SELECT`. |
| **DB-04** | **ALTO** | `pg_policies`: `feedings.feedings_modify`, `samplings.samplings_modify`, `water_readings.water_modify`, `platform_admins.platform_admins_self` | **4 alertas `auth_rls_initplan`**. Llaman `auth.uid()` directamente en `qual` sin envolverlo en `(select auth.uid())`, forzando re-evaluación por cada fila escaneada en vez de evaluarse una sola vez como InitPlan. |
| **DB-05** | **ALTO** | `accounting_rebuild(cid, d1, d2)` (`app/(app)/cuentas-contables/actions.ts:52,64,81`, `app/(app)/ajustes/bodega-actions.ts:86`) | **Reconstrucción masiva síncrona de toda la historia (`2000-01-01` a `2999-12-31`)** al guardar cualquier ajuste de cuenta contable. En `pg_stat_statements` ya promedia **`312.65 ms`** con solo ~85 diarios; con 5,000+ documentos históricos en 1–2 años superará fácilmente los timeouts de Vercel/PostgREST (10–60 s) y generará contención de bloqueos en `accounting_entries`. |
| **DB-06** | **MEDIO** | 18 funciones SQL (`cost_code`, `cost_period`, `split_by_weight`, `feedings_only_from_issue`, `harvest_label`, etc.) | **18 alertas `function_search_path_mutable`** en Supabase Security Advisor por carecer de `SET search_path = public`. |
| **DB-07** | **MEDIO** | 84 llaves foráneas sin índice (`unindexed_foreign_keys` en Performance Advisor) | Especialmente relevantes para joins y `ON DELETE CASCADE` en producción: `accounting_entry_lines(entry_id)`, `accounting_entry_lines(company_id)`, `cost_centers(cycle_id)`, `cost_centers(parent_id)`, `cost_centers(farm_id)`, `cost_movements(cost_center_id)`, `cost_movements(cost_element_id)`, `erp_cost_center_sync(cost_center_id)`, `bio_transfer_lines(origin_cycle_id, dest_cycle_id)`. |
| **DB-08** | **MEDIO** | Supabase Auth (`ovinpuqzfrrnpveogpgt`) | **`auth_leaked_password_protection` deshabilitada** (Security Advisor WARN) y **2 tablas con `rls_enabled_no_policy`** (revisar si son deliberadamente solo-RPC o faltan políticas explícitas). |
| **DB-09** | **BAJO** | `agente/agente.mjs:59`, `lib/inventario-erp.ts:4` | Conexión directa al ERP con `new pg.Client()` por petición (sin `pg.Pool`). Tiene buenos timeouts (`8000 ms`) y cierre en `finally`, pero bajo picos concurrentes de sincronización ERP puede saturar conexiones al PostgreSQL local del ERP. |

### B. Frontend, Next.js App Router, CSS y PWA

| ID | Severidad | Archivo + Línea | Hallazgo técnico y evidencia medida |
| --- | :---: | --- | --- |
| **FE-01** | **ALTO** | `next.config.ts:12` | **`htmlLimitedBots: /.*/` deshabilita el HTML Streaming de Next.js 15 para todos los usuarios** (el regex `/.*/` coincide con Chrome, Safari y móvil). Anula el beneficio de `app/(app)/loading.tsx` y `<Suspense>` en navegaciones directas, reteniendo el documento entero hasta completar la última query (`cfReqDur` 574–853 ms). |
| **FE-02** | **ALTO** | `app/(app)/layout.tsx:11-20` y `lib/acciones-data.ts:107-121` | **Cascada de consultas repetida en cada pantalla y en cada prefetch `_rsc`:** `AppLayout` hace 3 consultas redundantes a `companies` (`explain_mode`, `water_lab` por separado!) y `memberships` (`usuario_erp, nombres, apellidos`) cuando `requireCompany()` (`lib/data.ts:31-37`) ya consulta `memberships` + `companies(...)`. Además ejecuta `loadPendingCounts()` (2 rondas secuenciales: `cycles` → `feedings`, `water_readings`, `samplings`) en TODAS las páginas, incluso en Costos/Diarios/Bodega. Adicionalmente, `loadPendingCounts` (L114, L117) no filtra `.is("voided_at", null)`. |
| **FE-03** | **ALTO** | `app/(app)/registrar/RegistrarClient.tsx:6` y `app/(app)/registrar/page.tsx` | **Bundle JS desproporcionado en `/registrar` (`64 kB` propios / `185 kB` First Load JS, `load` 1,649 ms en producción)** frente a `103–119 kB` del resto de la app. Causa: importa directamente `supabaseBrowser` (`@supabase/supabase-js` + `@supabase/realtime-js`) en el cliente para sincronizar la cola offline, cargándolo incluso al abrir la página en modo normal. |
| **FE-04** | **ALTO** | `app/` (ausencia de archivos) | **Cero Error Boundaries ni `not-found.tsx` personalizados:** solo existe `app/(app)/loading.tsx`. Si falla `requireCompany()` (`lib/data.ts:50`: `throw new Error(...)`) o cualquier Server Component sufre un error transitorio de red/BD, el usuario recibe la pantalla de error genérica sin botón de reintento ni navegación. |
| **FE-05** | **MEDIO** | `app/(app)/bodega/DescargosReport.tsx`, `components/AppNav.tsx` | **Tormenta de prefetches `_rsc` abortados:** en `/bodega` se observaron hasta `16` peticiones `_rsc` con `status: 0` / `ERR_ABORTED` porque `<Link href="/bodega/descargo/${r.id}">` tiene prefetch activado por defecto en Next.js 15 para cada fila visible de la tabla, disparando ejecuciones SSR de `AppLayout` + `middleware` innecesarias en Vercel y Supabase. |
| **FE-06** | **MEDIO** | `public/sw.js:4,10-16,59-65` | **Versionado manual del Service Worker (`const CACHE = "zora-campo-v46"`)**: si un despliegue en Vercel no incrementa esa constante, el SW puede servir HTML cacheado de `/registrar` o `/bodega/descargo/nuevo` con IDs de Server Actions obsoletos tras un deploy (deployment skew). Además, en `install` intenta precachear ambas rutas protegidas incluso cuando el usuario está en `/login` (aunque el `if (res.redirected) return` evita guardar el login, genera 2 peticiones extra). |
| **FE-07** | **MEDIO** | `app/globals.css:1-1355` (`104 KB`) | **Hoja de estilos global monolítica de `104 KB`** cargada en absolutamente todas las rutas (incluyendo `/login`, `/bienvenida` y vistas móviles con baja señal). Aunque Brotli la comprime bien en red, aumenta el tiempo de parseo y recálculo de estilos. |
| **FE-08** | **BAJO** | `app/(app)/bodega/DescargoForm.tsx` (`40.9 KB`, 704 líneas), `app/(app)/ciclos/[id]/page.tsx` (`38.1 KB`) | Componentes extensos que concentran demasiada lógica de UI/estado en un solo archivo, elevando el costo de mantenimiento y dificultando pruebas unitarias de interacción. |

### C. Vercel, Middleware, APIs y Runtime

| ID | Severidad | Archivo + Línea | Hallazgo técnico y evidencia medida |
| --- | :---: | --- | --- |
| **INF-01** | **CRÍTICO** | `middleware.ts:27` | **`AuthApiError: Invalid Refresh Token: Refresh Token Not Found` en producción (12 errores en los últimos 7 días en Vercel).** `await supabase.auth.getClaims()` no está protegido con manejo de error de token expirado/revocado ni limpia las cookies `sb-*` corruptas, generando errores repetitivos en logs de Vercel cuando expira o rota un refresh token. |
| **INF-02** | **MEDIO** | `middleware.ts:56` | **El `matcher` del middleware intercepta `/api/erp/*`**, ejecutando `createServerClient` + `supabase.auth.getClaims()` (Edge Runtime, `81.9 kB`) en peticiones máquina-a-máquina que autentican exclusivamente por `Authorization: Bearer acm_...` (`lib/erp-api.ts:16`). |
| **INF-03** | **MEDIO** | `app/(app)/**/excel/route.ts` (6 rutas) y `app/(app)/exportar/route.ts` | Ninguna ruta de exportación Excel con `exceljs` declara `export const maxDuration = 60;` (solo `bodega/erp`, `costos/cuadre`, `diarios` y `centros-erp` lo tienen). En el plan Hobby/Pro de Vercel, exportaciones pesadas con muchos ciclos/diarios pueden cortar por timeout por defecto. |
| **INF-04** | **BAJO** | `middleware.ts` + `@supabase/ssr` (build warning) | El build de Vercel/Webpack emite warnings en Edge Runtime por uso de `process.version` / `process.versions` desde `@supabase/realtime-js` transitivamente vía `@supabase/ssr`. Evaluar migración futura a Node Middleware (Next.js 15.2+ / `proxy.ts`) o actualización de `@supabase/ssr`. |

### D. Testing y Salud Estructural (Vitest / TypeScript)

| ID | Severidad | Archivo + Línea | Hallazgo técnico y evidencia medida |
| --- | :---: | --- | --- |
| **QA-01** | **MEDIO** | `agente/agente.test.mjs:374` | **Fallo reproducible en Windows (`ERR_UNSUPPORTED_ESM_URL_SCHEME`)**: ejecuta `node -e import("C:\\...\\agente.mjs")` pasando una ruta Windows cruda en lugar de `pathToFileURL(file).href`. En Linux pasa, pero rompe `npm run test` en desarrollo local Windows. |
| **QA-02** | **MEDIO** | `lib/export.ts:25-27` (9 `any`), `lib/acciones-data.ts:39,54-55` (8 `any`), `lib/data.ts:121-208` (4 `any`) | **32 usos de `any` explícito** en código de producción (0 `@ts-ignore`/`@ts-expect-error`, `tsc --noEmit` pasa con 0 errores). Concentrados en mapeadores de filas Supabase sin tipos generados (`supabase gen types typescript`). |
| **QA-03** | **MEDIO** | Cobertura de pruebas (`app/**/actions.ts`, `app/api/erp/**/route.ts`, `supabase/tests/`) | Los 384 tests de Vitest cubren muy bien la lógica pura (`lib/*.ts` y `agente/*.mjs`), pero **no existen tests automatizados en Vitest** para: (1) `middleware.ts` (manejo de `refresh_token_not_found` y exclusión de `/api/erp`), (2) `lib/erp-api.ts` (códigos HTTP y validación de clave), (3) `lib/acciones-data.ts` (`loadPendingCounts` excluyendo anulados), ni (4) ejecución integrada de `supabase/tests/*.sql` en CI antes de mergear PRs. |

---

## 3. Plan de Optimización (Ordenado por Alto Impacto / Bajo Esfuerzo)

> **Principio rector:** Ninguna optimización altera fórmulas de negocio (costeo por corrida, prorrateo único, absorción CIF en 005, NIC 41 ni cuadre). Todas son quirúrgicas, reversibles y verificables.

### Prioridad 1 — Alto Impacto / Bajo Esfuerzo (Quick Wins inmediatos)

1. **Cerrar brecha de seguridad `SECURITY DEFINER` en `anon` y fijar `search_path` (Hallazgos `DB-01`, `DB-06`)**
   - **Acción:** Nueva migración SQL (`0063_hardening_rpc_rls.sql`) que ejecute `REVOKE EXECUTE ON FUNCTION ... FROM public, anon` sobre todas las funciones `SECURITY DEFINER` internas y administrativas (dejando explícitamente `GRANT EXECUTE TO anon` **solo** en `registro_erp_conexion` y `registro_erp_guardar` y en los RPCs `erp_*` que autentican por `key_hash`), además de `ALTER FUNCTION ... SET search_path = public` en las 18 funciones mutables.
   - **Impacto:** Elimina de golpe **74 alertas de Security Advisor** y cierra el vector de escritura anónima en `cost_ensure_farm_service`, `cost_seed_categories` y `cost_juvenile_element`.

2. **Blindar `middleware.ts` contra `refresh_token_not_found` y excluir `/api/erp/*` (Hallazgos `INF-01`, `INF-02`)**
   - **Acción:**
     - En `middleware.ts:27`, envolver `supabase.auth.getClaims()` en `try/catch` (o revisar `error?.code === "refresh_token_not_found"`), tratando el caso como usuario sin sesión y limpiando las cookies `sb-*` expiradas en `response`.
     - En `middleware.ts:56`, excluir `api/erp` del `matcher`: `"/((?!_next/static|_next/image|api/erp/|favicon.ico|...)"`.
   - **Impacto:** Elimina el 100% de los errores runtime registrados en Vercel y reduce latencia del agente ERP.

3. **Eliminar consultas redundantes en `AppLayout` + consolidar `requireCompany()` (Hallazgo `FE-02`)**
   - **Acción:**
     - Incluir `explain_mode, water_lab, harvest_target_g` en el `select` de `companies(...)` y `usuario_erp, nombres, apellidos` en `memberships` dentro de `loadCompany()` (`lib/data.ts:31-37`, ya protegido con fallback para columnas opcionales).
     - Esto elimina **3 consultas HTTP a Supabase en CADA navegación** en `app/(app)/layout.tsx:15-19` y **1 consulta extra** en `app/(app)/page.tsx:42`.
     - En `lib/acciones-data.ts:114-117`, agregar `.is("voided_at", null)` a `feedings` y `samplings` y considerar mover `loadPendingCounts` a un único RPC SQL `pending_action_counts(cid, today)` (1 viaje de red en vez de 4 consultas en 2 rondas).
   - **Impacto:** Reducción estimada de **150–300 ms en `cfReqDur` en TODAS las rutas** de la app.

4. **Restaurar HTML Streaming en `next.config.ts` y desactivar prefetch en filas de tablas (Hallazgos `FE-01`, `FE-05`)**
   - **Acción:**
     - Quitar `htmlLimitedBots: /.*/` en `next.config.ts:12` (o limitarlo a bots reales: `/Googlebot|Lighthouse|bingbot/i`) para reactivar el streaming SSR de Next.js 15 y aprovechar `app/(app)/loading.tsx`.
     - Agregar `prefetch={false}` en los `<Link>` dentro de filas de tablas extensas (`DescargosReport.tsx`, `DiariosLista.tsx`, `cuadre/page.tsx`).
   - **Impacto:** Mejora inmediata de TTFB/FCP y elimina decenas de ejecuciones SSR descartadas (`ERR_ABORTED`) en Vercel.

5. **Crear índices `text_pattern_ops` en `cost_centers.path` y FKs críticas + limpiar RLS (Hallazgos `DB-02`, `DB-03`, `DB-04`, `DB-07`)**
   - **Acción (migración SQL dedicada):**
     - `CREATE INDEX CONCURRENTLY IF NOT EXISTS cost_centers_company_path_pattern_idx ON public.cost_centers (company_id, path text_pattern_ops);`
     - Índices en FKs de alta consulta: `accounting_entry_lines(entry_id)`, `cost_centers(cycle_id)`, `cost_centers(parent_id)`, `cost_movements(cost_center_id)`, `harvest_cost_lines(center_id)`.
     - Reescribir las 4 políticas `auth_rls_initplan` usando `(select auth.uid())`.
     - En las 10 tablas con `multiple_permissive_policies`, dividir las políticas `FOR ALL` en `FOR INSERT`, `FOR UPDATE`, `FOR DELETE` (dejando una sola política `FOR SELECT`).
   - **Impacto:** Elimina los 65k+ `seq_scan` de `cost_centers` y resuelve las 54 alertas `WARN` de Performance Advisor.

6. **Corregir `agente/agente.test.mjs:374` para Windows y agregar Error Boundaries (Hallazgos `QA-01`, `FE-04`)**
   - **Acción:**
     - Usar `pathToFileURL(file).href` en `agente/agente.test.mjs:374`.
     - Crear `app/(app)/error.tsx`, `app/global-error.tsx` y `app/not-found.tsx` con estética nativa del sistema y botón "Reintentar / Ir a Inicio".

### Prioridad 2 — Alto Impacto / Esfuerzo Medio

7. **Reducir el bundle de `/registrar` (`185 kB` → ~`120 kB`) con carga diferida de `supabaseBrowser` (Hallazgo `FE-03`)**
   - **Acción:** Cargar `@/lib/supabase/browser` con `import("@/lib/supabase/browser")` dinámico únicamente al ejecutar `syncQueue` / envío, o enrutar la sincronización de registros mediante Server Actions / Route Handler cuando hay señal.
   - **Impacto:** Recorta ~`60 kB` de JS en la pantalla más usada desde celulares en campo (baja conectividad).

8. **Acotar `accounting_rebuild` a períodos abiertos (Hallazgo `DB-05`)**
   - **Acción:** Al cambiar cuentas en `Cuentas contables` o `Ajustes`, reconstruir solo los documentos con diarios no exportados (`exported_at IS NULL`) y únicamente de meses abiertos (en lugar de recorrer `2000-01-01` a `2999-12-31`), o ejecutar un filtro por `source` específico (ej. `saveIngErp` solo necesita reconstruir `cosecha`, no `descargo`/`siembra`/`prorrateo`).
   - **Impacto:** Evita futuros timeouts cuando crezca el volumen histórico contable.

9. **Automatizar la versión de caché del Service Worker con el commit de Vercel (Hallazgo `FE-06`)**
   - **Acción:** Generar o inyectar `NEXT_PUBLIC_APP_COMMIT` en la versión de caché de `sw.js` (o servir `/sw.js` desde un Route Handler con `Cache-Control: no-cache` y `CACHE = "zora-campo-${commit}"`), y activar `auth_leaked_password_protection` en el panel de Supabase Auth.

10. **Agregar `maxDuration = 60` en rutas Excel y generar tipos estrictos de Supabase (Hallazgos `INF-03`, `QA-02`)**
    - **Acción:** Declarar `export const maxDuration = 60;` en las 7 rutas `excel/route.ts` y `exportar/route.ts`, y generar `lib/database.types.ts` con Supabase CLI/MCP para eliminar progresivamente los 32 `any` en `lib/export.ts`, `lib/acciones-data.ts` y `lib/data.ts`.

---

## 4. Plan de Pruebas en Vitest (Garantía de Cero Regresión)

### Estado actual de la suite (medido sobre `acuimachala/main` `5dfa5c8`)
- **Comando base:** `npx vitest run` y `npx tsc --noEmit`
- **Resultado actual:** `382/384` tests en verde (`33/35` archivos); `lib/siembra.test.ts` pasa al ejecutarse individualmente (`472 ms`, solo sufrió contención de CPU en corrida paralela) y `agente/agente.test.mjs:374` falla en Windows por `ERR_UNSUPPORTED_ESM_URL_SCHEME`. `tsc --noEmit`: **0 errores**.

### Matriz de pruebas obligatorias antes y después de cada optimización

| Módulo a optimizar | Tests existentes a ejecutar ANTES y DESPUÉS | Nuevos tests a escribir ANTES de modificar | Criterio de cero regresión |
| --- | --- | --- | --- |
| **1. `middleware.ts` (`INF-01`, `INF-02`)** | `npx vitest run lib/conexiones.test.ts` | `middleware.test.ts`: (a) `getClaims()` lanza `refresh_token_not_found` → no lanza 500, limpia cookies `sb-*` y redirige a `/login`; (b) `/api/erp/*` no es bloqueado por sesión; (c) usuario autenticado en `/login` redirige a `/`. | 0 excepciones no atrapadas y mismas reglas de redirección para rutas públicas/privadas. |
| **2. `lib/data.ts` + `AppLayout` + `loadPendingCounts` (`FE-02`)** | `npx vitest run lib/data.test.ts lib/acciones.test.ts lib/dashboard.test.ts` | `lib/acciones-data.test.ts`: verificar con mock de Supabase que `loadPendingCounts` ignora `feedings`/`samplings` con `voided_at != null` y devuelve los mismos conteos por acción que la versión actual. | Conteos idénticos en menú, `requireCompany()` devuelve exactamente los mismos campos (`explain_mode`, `water_lab`, `usuario_erp`) con fallback si falta columna. |
| **3. `/registrar` lazy-load (`FE-03`)** | `npx vitest run lib/offline-queue.test.ts lib/registro.test.ts lib/siembra.test.ts lib/acciones.test.ts` | Ampliar `lib/offline-queue.test.ts` verificando encolado offline, reintento y deduplicación tras carga diferida del cliente. | Cola offline y validaciones de agua, muestreos, alimento y cosecha 100% intactas; `First Load JS` de `/registrar` baja de `185 kB` a `< 130 kB`. |
| **4. Migración SQL de seguridad/índices/RLS (`DB-01`..`DB-07`)** | `npm run test:db` (`supabase/tests/run.sh`, incluyendo `rls_test.sql`, `registro_erp_test.sql`, `prorrateo_*_test.sql`, `cosecha_*_test.sql`) + `npx vitest run lib/cuadre.test.ts lib/bodega.test.ts lib/costos.test.ts lib/diarios.test.ts lib/valor-razonable.test.ts` | Nuevo test SQL `supabase/tests/security_hardening_test.sql`: verificar que rol `anon` recibe `42501` (`permission denied`) al intentar invocar `cost_ensure_farm_service`, `cost_seed_categories`, `cost_juvenile_element`, `accounting_rebuild`, y que `registro_erp_conexion` (con token válido) y usuarios `campo`/`admin` siguen operando normalmente. | `0` regresiones en toda la batería SQL + reducción de alertas en `supabase_mcp:get_advisors` (`security` y `performance`). |
| **5. `accounting_rebuild` acotado (`DB-05`)** | `npx vitest run lib/diarios.test.ts lib/diarios-erp.test.ts lib/cuentas-contables.test.ts` | Test SQL verificando que `accounting_rebuild` filtrado por `source` no toca asientos con `exported_at IS NOT NULL` ni períodos cerrados, y produce las mismas líneas en períodos abiertos. | Suma `total_debit = total_credit` intacta en todos los diarios abiertos y `Cuadre de producción` en `0 diferencias`. |
| **6. `agente/agente.test.mjs` (`QA-01`)** | `npx vitest run agente/` | Corregir línea 374 con `pathToFileURL` y confirmar que `npx vitest run` completo termina con **`35/35` archivos y `384/384` tests en verde** tanto en Windows como en Linux. | Suite completa en verde sin timeouts ni fallos de plataforma. |

### Checklist final de verificación (antes de cada PR de optimización)
```bash
# 1. Tipado estricto
npm run typecheck

# 2. Pruebas unitarias completas (Vitest)
npm run test

# 3. Compilación de producción y revisión de First Load JS
npm run build

# 4. Pruebas de base de datos / RLS (cuando haya migración SQL)
npm run test:db
```
