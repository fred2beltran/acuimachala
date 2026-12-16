-- ============================================================================
-- Script consolidado de permisos del Agente Acuimachala (v1.0 → v1.13.2)
-- para habilitar una nueva base de datos del ERP Jireh (ej. plomo2025).
--
-- IMPORTANTE SOBRE EL ESQUEMA DE LA BD DEL ERP:
--   Acuimachala NO crea ni modifica tablas ni columnas (0 ALTER TABLE) en el ERP.
--   Solo lee y escribe sobre las tablas nativas de Jireh con consultas fijas.
--   Este script reúne TODOS los permisos GRANT acumulados desde v1.2 hasta v1.13.2
--   + verificación de prerrequisitos al final.
--
-- USO:
--   1. Conéctate a la BD del ERP (ej. plomo2025 en 10.100.46.35:54320) como
--      dueño de las tablas o superusuario (postgres / sisconti).
--   2. Si usarás un usuario dedicado (recomendado, ej. acuimachala_app), créalo
--      primero o reemplaza el valor de `v_user` en el bloque DO de abajo.
--      (Si la conexión usa directamente el dueño de las tablas como `sisconti`,
--      los GRANT son seguros/idempotentes y el bloque final verifica que la BD
--      tenga transacciones, tipos de diario y periodos listos.)
-- ============================================================================

DO $$
DECLARE
  -- Cambia aquí el usuario PostgreSQL configurado en Ajustes › Conexiones:
  v_user text := 'sisconti';
  v_sec_def boolean;
BEGIN
  -- 1. Acceso a esquemas
  EXECUTE format('GRANT USAGE ON SCHEMA public TO %I', v_user);
  IF EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = 'comercial') THEN
    EXECUTE format('GRANT USAGE ON SCHEMA comercial TO %I', v_user);
    EXECUTE format('GRANT SELECT ON comercial.usuario TO %I', v_user);
  END IF;

  -- 2. Lectura de inventario, catálogo, usuarios, ejercicios, periodos y contabilidad (v1.2 – v1.12)
  EXECUTE format(
    'GRANT SELECT ON
       public.saeprbo, public.saeprod, public.saelinp, public.saegrpr,
       public.saecate, public.saemarc, public.saeunid,
       public.saeccosn, public.saeejer, public.saeprdo, public.saemone, public.saetcam,
       public.saedefi, public.saeminv, public.saedmov, public.saecost,
       public.saeuminv_an, public.saeminv_an, public.saedmov_an,
       public.saeasto, public.saedasi, public.saetidu, public.saesecu,
       public.saecuen, public.saeasto_an, public.saedasi_an
     TO %I',
    v_user
  );

  -- 3. Centros de costo (v1.5): solo INSERT de códigos faltantes en saeccosn
  EXECUTE format('GRANT INSERT ON public.saeccosn TO %I', v_user);

  -- 4. Movimientos de inventario: egresos C001, ingresos 005, stock y kardex (v1.6 – v1.10)
  EXECUTE format('GRANT INSERT ON public.saeminv, public.saedmov, public.saecost TO %I', v_user);
  EXECUTE format('GRANT UPDATE (defi_trs_defi) ON public.saedefi TO %I', v_user);
  EXECUTE format('GRANT UPDATE (prbo_dis_prod, prbo_uco_prod) ON public.saeprbo TO %I', v_user);
  EXECUTE format('GRANT UPDATE (cost_est_cost) ON public.saecost TO %I', v_user);

  -- 5. Anulación de movimientos de inventario (v1.6 – v1.9.1)
  EXECUTE format('GRANT INSERT ON public.saeminv_an, public.saedmov_an, public.saeuminv_an TO %I', v_user);
  EXECUTE format(
    'GRANT UPDATE (
       minv_est_minv, minv_tot_minv, minv_con_iva, minv_sin_iva, minv_iva_valo,
       minv_otr_valo, minv_fle_minv, minv_imp_tot, minv_dge_valo,
       minv_comp_cont, minv_tran_minv
     ) ON public.saeminv TO %I',
    v_user
  );
  EXECUTE format(
    'GRANT UPDATE (
       dmov_est_dmov, dmov_can_dmov, dmov_cun_dmov, dmov_cto_dmov, dmov_pun_dmov, dmov_cost_pro,
       dmov_can_entr, dmov_con_dmov, dmov_pto_dmov, dmov_ds1_dmov, dmov_ds2_dmov, dmov_ds3_dmov,
       dmov_ds4_dmov, dmov_des_tota, dmov_imp_dmov, dmov_iva_dmov, dmov_ice_dmov, dmov_pto1_dmov,
       dmov_cod_lote
     ) ON public.saedmov TO %I',
    v_user
  );

  -- 6. Diarios contables al ERP (v1.11 – v1.11.1)
  EXECUTE format('GRANT INSERT ON public.saeasto, public.saedasi TO %I', v_user);
  EXECUTE format('GRANT INSERT, UPDATE (secu_asi_comp, secu_dia_comp) ON public.saesecu TO %I', v_user);
  IF to_regclass('public.saedasi_dasi_cod_dasi_seq') IS NOT NULL THEN
    EXECUTE format('GRANT USAGE ON SEQUENCE public.saedasi_dasi_cod_dasi_seq TO %I', v_user);
  END IF;

  -- 7. Anulación de asientos contables (v1.13 – v1.13.1)
  EXECUTE format('GRANT INSERT ON public.saeasto_an, public.saedasi_an TO %I', v_user);
  EXECUTE format('GRANT UPDATE (asto_est_asto, asto_vat_asto, asto_usu_modi, asto_fec_modi) ON public.saeasto TO %I', v_user);
  EXECUTE format('GRANT UPDATE (dasi_dml_dasi, dasi_cml_dasi, dasi_dme_dasi, dasi_cme_dasi) ON public.saedasi TO %I', v_user);
  IF to_regclass('public.saedasi_an_dasi_cod_dasi_seq') IS NOT NULL THEN
    EXECUTE format('GRANT USAGE ON SEQUENCE public.saedasi_an_dasi_cod_dasi_seq TO %I', v_user);
  END IF;

  -- 8. Esquema de auditoría del ERP (solo si existe y audit.if_modified_func NO es SECURITY DEFINER)
  IF EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = 'audit') THEN
    SELECT p.prosecdef INTO v_sec_def
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'audit' AND p.proname = 'if_modified_func'
     LIMIT 1;
    IF coalesce(v_sec_def, false) = false THEN
      EXECUTE format('GRANT USAGE ON SCHEMA audit TO %I', v_user);
      EXECUTE format('GRANT INSERT ON ALL TABLES IN SCHEMA audit TO %I', v_user);
      EXECUTE format('GRANT USAGE ON ALL SEQUENCES IN SCHEMA audit TO %I', v_user);
    END IF;
  END IF;
END $$;

-- ============================================================================
-- VERIFICACIÓN DE PRERREQUISITOS EN LA NUEVA BD DEL ERP (solo lectura)
-- ============================================================================
-- A. Tablas requeridas que falten (debe devolver 0 filas)
WITH req(sch, tbl) AS (
  VALUES
    ('comercial','usuario'),
    ('public','saeprbo'), ('public','saeprod'), ('public','saelinp'), ('public','saegrpr'),
    ('public','saecate'), ('public','saemarc'), ('public','saeunid'), ('public','saeccosn'),
    ('public','saeejer'), ('public','saeprdo'), ('public','saemone'), ('public','saetcam'), ('public','saedefi'),
    ('public','saeminv'), ('public','saedmov'), ('public','saecost'), ('public','saeminv_an'),
    ('public','saedmov_an'), ('public','saeuminv_an'), ('public','saeasto'), ('public','saedasi'),
    ('public','saetidu'), ('public','saesecu'), ('public','saecuen'), ('public','saeasto_an'),
    ('public','saedasi_an')
)
SELECT r.sch || '.' || r.tbl AS tabla_faltante
  FROM req r
 WHERE to_regclass(r.sch || '.' || r.tbl) IS NULL;

-- B. Secuenciales de inventario configurados (C001 egresos y 005 ingresos)
SELECT defi_cod_empr, defi_cod_sucu, defi_cod_modu, defi_tip_defi, defi_cod_tran, defi_trs_defi
  FROM public.saedefi
 WHERE trim(defi_cod_tran) IN ('C001', '005')
 ORDER BY defi_cod_empr, defi_cod_tran;

-- C. Tipos de diario configurados en saetidu (009 cosecha, 010 descargo/siembra, 051 otros)
SELECT tidu_cod_empr, tidu_cod_modu, tidu_cod_tidu, tidu_des_tidu, tidu_tip_tidu
  FROM public.saetidu
 WHERE trim(tidu_cod_tidu) IN ('009', '010', '051')
 ORDER BY tidu_cod_empr, tidu_cod_tidu;

-- D. Ejercicios abiertos en saeejer
SELECT ejer_cod_empr, ejer_cod_ejer, ejer_fec_inil, ejer_fec_finl, ejer_est_ejer
  FROM public.saeejer
 WHERE ejer_est_ejer = 'A'
 ORDER BY ejer_cod_empr, ejer_fec_inil DESC;
