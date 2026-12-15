-- Permisos del agente 1.13 (anular asientos que grabó la app). Ejecutar en el ERP como dueño de las tablas.
-- Cambia «usuario_agente» por el usuario con el que se conecta el agente.
GRANT SELECT, INSERT ON public.saeasto_an TO usuario_agente;
GRANT SELECT, INSERT ON public.saedasi_an TO usuario_agente;
GRANT SELECT ON public.saedasi TO usuario_agente;
GRANT UPDATE (asto_est_asto, asto_vat_asto, asto_usu_modi, asto_fec_modi) ON public.saeasto TO usuario_agente;
GRANT UPDATE (dasi_dml_dasi, dasi_cml_dasi, dasi_dme_dasi, dasi_cme_dasi) ON public.saedasi TO usuario_agente;
-- saeminv: UPDATE (minv_est_minv, minv_comp_cont, minv_tran_minv) ya está en grants_1.11.sql.
-- Si saedasi_an tiene una secuencia propia (columna serial), también:
-- GRANT USAGE ON SEQUENCE public.saedasi_an_dasi_cod_dasi_seq TO usuario_agente;
