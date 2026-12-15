\set ON_ERROR_STOP on
-- 0065: dos siembras con el mismo asiento → la segunda vuelve a pendiente; los descargos (lote) no se tocan.
reset role;
select id as company_a from companies where name = 'Camaronera A' \gset
insert into accounting_entries(company_id, source, source_id, date, doc, status, total_debit, total_credit, exported_at)
  values (:'company_a', 'siembra', gen_random_uuid(), '2026-10-08', 'Siembra PISCINA 01', 'listo', 1632.80, 1632.80, now()) returning id as s1 \gset
insert into accounting_entries(company_id, source, source_id, date, doc, status, total_debit, total_credit, exported_at)
  values (:'company_a', 'siembra', gen_random_uuid(), '2026-10-10', 'Siembra PISCINA 01', 'listo', 816.40, 816.40, now()) returning id as s2 \gset
insert into accounting_entries(company_id, source, source_id, date, doc, status, total_debit, total_credit, exported_at)
  values (:'company_a', 'descargo', gen_random_uuid(), '2026-10-05', 'DA-R1', 'listo', 10, 10, now()) returning id as d1 \gset
insert into accounting_entries(company_id, source, source_id, date, doc, status, total_debit, total_credit, exported_at)
  values (:'company_a', 'descargo', gen_random_uuid(), '2026-10-06', 'DA-R2', 'listo', 10, 10, now()) returning id as d2 \gset
insert into erp_journals(company_id, month, source, part, referencia, tidu, asto_code, status, total, lines)
  values (:'company_a', '2026-10', 'siembra', 1, 'ACUIMACHALA SIEMBRA Siembra PISCINA 01', '010', '0101000000002', 'existia', 1632.80, 2) returning id as js \gset
insert into erp_journals(company_id, month, source, part, referencia, tidu, asto_code, status, total, lines)
  values (:'company_a', '2026-10', 'descargo', 1, 'ACUIMACHALA DIARIO DESCARGO 2026-10', '010', '0101000000001', 'enviado', 20, 2) returning id as jd \gset
update accounting_entries set erp_journal_id = :'js' where id in (:'s1', :'s2');
update accounting_entries set erp_journal_id = :'jd' where id in (:'d1', :'d2');
\i :migr
\i :migr
select set_config('t.s1', :'s1', false) is not null as a, set_config('t.s2', :'s2', false) is not null as b;
do $$ begin
  if (select erp_journal_id is null or exported_at is null from accounting_entries where id = current_setting('t.s1')::uuid) then raise exception 'FALLO: se desmarcó la 1.ª siembra'; end if;
  if (select erp_journal_id is not null or exported_at is not null from accounting_entries where id = current_setting('t.s2')::uuid) then raise exception 'FALLO: la 2.ª siembra sigue con el asiento de la 1.ª'; end if;
  if (select count(*) from accounting_entries where doc in ('DA-R1', 'DA-R2') and erp_journal_id is not null and exported_at is not null) <> 2 then raise exception 'FALLO: se tocaron descargos del lote'; end if;
end $$;
delete from accounting_entries where doc in ('Siembra PISCINA 01', 'DA-R1', 'DA-R2');
delete from erp_journals where month = '2026-10';
select 'diarios_erp_reparar_test OK' as resultado;
