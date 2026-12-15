\set ON_ERROR_STOP on
-- 0063: diarios contables al ERP. Registro del asiento, partes y permisos.

reset role;
select id as company_a from companies where name = 'Camaronera A' \gset
insert into accounting_entries(company_id, source, source_id, date, doc, status, total_debit, total_credit)
  values (:'company_a', 'descargo', gen_random_uuid(), '2026-11-15', 'DA-T1', 'listo', 80, 80) returning id as e1 \gset
insert into accounting_entries(company_id, source, source_id, date, doc, status, total_debit, total_credit)
  values (:'company_a', 'descargo', gen_random_uuid(), '2026-11-20', 'DA-T2', 'incompleto', 0, 0) returning id as e2 \gset
select set_config('t.e1', :'e1', false) is not null as ok, set_config('t.e2', :'e2', false) is not null as ok2;

-- Ajustes por defecto: vista previa, tipos elegidos por Freddy, MY.
do $$ begin
  if exists (select 1 from inventory_settings where erp_asto_mode <> 'vista_previa' or erp_asto_estado <> 'MY'
             or erp_asto_tidu->>'descargo' <> '010' or erp_asto_tidu->>'cosecha' <> '009' or erp_asto_tidu->>'prorrateo' <> '051') then
    raise exception 'FALLO: valores por defecto de 0063'; end if;
end $$;

-- Campo no puede registrar un asiento.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000c', false);
\set ON_ERROR_STOP off
select erp_journal_record(:'company_a', '2026-11', 'descargo', 1, 'ACUIMACHALA DIARIO DESCARGO 2026-11', '010', '0101100000001', 'enviado', 80, 2, 'x', array[:'e1'::uuid]);
\set ON_ERROR_STOP on
reset role;
do $$ begin
  if exists (select 1 from erp_journals) then raise exception 'FALLO: campo registró un asiento'; end if;
end $$;

-- La administración: parte 1, marca solo lo listo; repetir no duplica; la siguiente es la parte 2.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select erp_journal_next_part(:'company_a', '2026-11', 'descargo') as p1 \gset
select erp_journal_record(:'company_a', '2026-11', 'descargo', :p1, 'ACUIMACHALA DIARIO DESCARGO 2026-11', '010', '0101100000001', 'enviado', 80, 2, 'ok', array[:'e1'::uuid, :'e2'::uuid]) as n1 \gset
select erp_journal_record(:'company_a', '2026-11', 'descargo', :p1, 'ACUIMACHALA DIARIO DESCARGO 2026-11', '010', '0101100000001', 'existia', 80, 2, 'ok', array[:'e1'::uuid]) as n2 \gset
select erp_journal_next_part(:'company_a', '2026-11', 'descargo') as p2 \gset
select count(*) as vistos from erp_journals \gset
reset role;
select set_config('t.p1', :'p1', false) is not null as a, set_config('t.n1', :'n1', false) is not null as b,
       set_config('t.n2', :'n2', false) is not null as c, set_config('t.p2', :'p2', false) is not null as d,
       set_config('t.vistos', :'vistos', false) is not null as e;
do $$ begin
  if current_setting('t.p1') <> '1' or current_setting('t.p2') <> '2' then raise exception 'FALLO: partes % y %', current_setting('t.p1'), current_setting('t.p2'); end if;
  if current_setting('t.n1') <> '1' or current_setting('t.n2') <> '0' then raise exception 'FALLO: marcados % y %', current_setting('t.n1'), current_setting('t.n2'); end if;
  if current_setting('t.vistos') <> '1' then raise exception 'FALLO: la administración no ve su asiento'; end if;
  if (select count(*) from erp_journals) <> 1 or (select status from erp_journals) <> 'existia' then raise exception 'FALLO: asiento duplicado o sin actualizar'; end if;
  if (select exported_at is null or erp_journal_id is null from accounting_entries where id = current_setting('t.e1')::uuid) then raise exception 'FALLO: e1 no quedó exportado'; end if;
  if (select exported_at is not null from accounting_entries where id = current_setting('t.e2')::uuid) then raise exception 'FALLO: se marcó un movimiento incompleto'; end if;
end $$;

-- Otra empresa no ve el asiento ni puede pedir la parte.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', false);
select count(*) as ajenos from erp_journals \gset
select erp_journal_next_part(:'company_a', '2026-11', 'descargo') is null as sin_parte \gset
reset role;
select set_config('t.ajenos', :'ajenos', false) is not null as a, set_config('t.sin', :'sin_parte', false) is not null as b;
do $$ begin
  if current_setting('t.ajenos') <> '0' or current_setting('t.sin') <> 't' then raise exception 'FALLO: otra empresa ve los asientos'; end if;
end $$;
reset role;
delete from accounting_entries where doc in ('DA-T1', 'DA-T2');
delete from erp_journals;
select 'diarios_erp_test OK' as resultado;
