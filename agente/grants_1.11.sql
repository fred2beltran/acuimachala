-- Permisos del agente 1.11 (diarios contables al ERP). Cambia acuimachala_agente por el usuario de la conexión.
GRANT SELECT ON public.saeasto, public.saetidu TO acuimachala_agente;
GRANT INSERT ON public.saeasto, public.saedasi TO acuimachala_agente;
GRANT USAGE ON SEQUENCE public.saedasi_dasi_cod_dasi_seq TO acuimachala_agente;
-- Secuencial de asientos del ERP (como mayorizacion_class::secu_asto).
GRANT SELECT, INSERT, UPDATE (secu_asi_comp, secu_dia_comp) ON public.saesecu TO acuimachala_agente;
-- Egresos/ingresos que contabiliza el asiento quedan mayorizados, como los deja el ERP.
GRANT UPDATE (minv_est_minv, minv_comp_cont, minv_tran_minv) ON public.saeminv TO acuimachala_agente;
-- Plan de cuentas (para revisar que existan las cuentas antes de grabar). Si la tabla tiene otro nombre, omite esta línea.
GRANT SELECT ON public.saecuen TO acuimachala_agente;
-- Auditoría del ERP: solo si audit.if_modified_func NO es SECURITY DEFINER (consulta F de consulta_asientos_erp_2.sql).
-- GRANT USAGE ON SCHEMA audit TO acuimachala_agente;
-- GRANT INSERT ON ALL TABLES IN SCHEMA audit TO acuimachala_agente;
-- GRANT USAGE ON ALL SEQUENCES IN SCHEMA audit TO acuimachala_agente;
