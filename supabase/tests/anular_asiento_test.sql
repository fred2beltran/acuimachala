\set ON_ERROR_STOP on
-- 0066: anular un asiento registra «anulado», libera la referencia y devuelve sus movimientos a pendiente.
reset role;
select id as company_a from companies where name = 'Camaronera A' \gset
insert into accounting_entries(company_id, source, source_id, date, doc, status, total_debit, total_credit, exported_at)
  values (:'company_a', 'siembra', gen_random_uuid(), '2026-09-08', 'Siembra P-AN', 'listo', 100, 100, now()) returning id as e1 \gset
insert into erp_journals(company_id, month, source, part, referencia, tidu, asto_code, status, total, lines)
  values (:'company_a', '2026-09', 'siembra', 1, 'ACUIMACHALA SIEMBRA Siembra P-AN #x', '010', '0100900000001', 'enviado', 100, 2) returning id as j1 \gset
update accounting_entries set erp_journal_id = :'j1' where id = :'e1';

-- Campo no puede anular.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000c', false);
\set ON_ERROR_STOP off
select erp_journal_void(:'company_a', :'j1', 'x');
\set ON_ERROR_STOP on
reset role;
select set_config('t.j1', :'j1', false) is not null as a, set_config('t.e1', :'e1', false) is not null as b;
do $$ begin
  if (select status from erp_journals where id = current_setting('t.j1')::uuid) <> 'enviado' then raise exception 'FALLO: campo anuló'; end if;
end $$;

-- La administración anula; repetir no hace nada.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select erp_journal_void(:'company_a', :'j1', 'Asiento anulado') as n1 \gset
select erp_journal_void(:'company_a', :'j1', 'otra vez') as n2 \gset
reset role;
select set_config('t.n1', :'n1', false) is not null as a, set_config('t.n2', :'n2', false) is not null as b;
do $$ begin
  if current_setting('t.n1') <> '1' or current_setting('t.n2') <> '0' then raise exception 'FALLO: liberados % y %', current_setting('t.n1'), current_setting('t.n2'); end if;
  if (select status <> 'anulado' or referencia not like 'ACUIMACHALA SIEMBRA Siembra P-AN #x · ANULADO %' or info->>'estado' <> 'AN' or voided_at is null
        from erp_journals where id = current_setting('t.j1')::uuid) then raise exception 'FALLO: asiento no quedó anulado'; end if;
  if (select exported_at is not null or erp_journal_id is distinct from current_setting('t.j1')::uuid from accounting_entries where id = current_setting('t.e1')::uuid)
    then raise exception 'FALLO: el movimiento no volvió a pendiente'; end if;
end $$;

-- Se puede volver a enviar con la misma referencia: nuevo asiento, el movimiento queda con él.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select erp_journal_next_part(:'company_a', '2026-09', 'siembra') as p2 \gset
select erp_journal_record(:'company_a', '2026-09', 'siembra', :p2, 'ACUIMACHALA SIEMBRA Siembra P-AN #x', '010', '0100900000002', 'enviado', 100, 2, 'ok', array[:'e1'::uuid]) as n3 \gset
reset role;
do $$ begin
  if (select count(*) from erp_journals where month = '2026-09') <> 2 then raise exception 'FALLO: no se creó el nuevo asiento'; end if;
  if (select j.asto_code from accounting_entries e join erp_journals j on j.id = e.erp_journal_id where e.id = current_setting('t.e1')::uuid) <> '0100900000002'
    then raise exception 'FALLO: el movimiento no quedó con el nuevo asiento'; end if;
end $$;
delete from accounting_entries where doc = 'Siembra P-AN';
delete from erp_journals where month = '2026-09';
select 'anular_asiento_test OK' as resultado;
