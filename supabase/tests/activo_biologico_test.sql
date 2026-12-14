\set ON_ERROR_STOP on
-- 0056: todo descargo a piscina entra a 1.2.03.01.001 (caso de Freddy: la cal de P01 de la camaronera 52 iba a
-- 5.1.01.04.022). La cosecha final de P01 sale toda de 1.2.03.01.001 y el cuadre libro/diarios queda en cero.
reset role;
select id as company_a from companies where name = 'Camaronera A' \gset
select id as f52 from farms where company_id = :'company_a' and code = '52' \gset
select y.id as cy1 from cycles y join ponds p on p.id = y.pond_id where p.farm_id = :'f52' and p.name = 'P01' \gset
\ir ../migrations/0056_activo_biologico.sql
\ir ../migrations/0056_activo_biologico.sql
reset role;
select set_config('t.cy1', :'cy1', false) is not null as ok, set_config('t.cid', :'company_a', false) is not null as ok2;
do $$
declare cy uuid := current_setting('t.cy1')::uuid; lns text;
begin
  -- Descargo de cal y balanceado a P01: el debe es 1.2.03.01.001 con el centro de la corrida; nada en 5.1.01.04.022.
  select string_agg(l.account_code || ' ' || coalesce(l.cost_center_code, '-') || ' ' || l.debit || '/' || l.credit, ', ' order by l.line_no) into lns
    from accounting_entry_lines l join accounting_entries e on e.id = l.entry_id
    join feed_issues fi on fi.id = e.source_id
   where e.source = 'descargo' and exists (select 1 from feed_issue_lines x where x.issue_id = fi.id and x.item_code = 'CAL52');
  if lns like '%5.1.01.04.022%' or lns not like '1.2.03.01.001 %.30 354.10/0.00%' then raise exception 'FALLO: descargo a piscina (%)', lns; end if;
  -- La final de P01: entero 354,10 / animales vivos 354,10, una sola cuenta.
  select string_agg(l.account_code || ' ' || l.debit || '/' || l.credit, ', ' order by l.line_no) into lns
    from accounting_entry_lines l join accounting_entries e on e.id = l.entry_id
    join harvests h on h.id = e.source_id where e.source = 'cosecha' and h.cycle_id = cy and h.voided_at is null;
  if lns <> '1.1.07.01.001 354.10/0.00, 1.2.03.01.001 0.00/354.10' then raise exception 'FALLO: diario de la final (%)', lns; end if;
  -- Un descargo sin piscina (Prorratea) sigue con la cuenta del producto y sin centro.
  if not exists (select 1 from accounting_entry_lines l join accounting_entries e on e.id = l.entry_id
                  where e.source = 'descargo' and e.status <> 'anulado' and l.debit > 0 and l.account_code = '5.2.01.02.004' and l.cost_center_code is null)
  then raise exception 'FALLO: descargo Prorratea perdió su cuenta sin centro'; end if;
  if exists (select 1 from accounting_entry_lines l join accounting_entries e on e.id = l.entry_id
              where e.source = 'descargo' and e.status <> 'anulado' and e.exported_at is null and l.debit > 0
                and l.cost_center_code is not null and l.account_code <> '1.2.03.01.001') then raise exception 'FALLO: descargo con centro fuera de 1.2.03.01.001'; end if;
end $$;
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select saldo || '/' || diario_saldo as cq from cuadre_corridas(array[:'cy1'::uuid]) \gset
reset role;
select set_config('t.cq', :'cq', false) is not null as ok;
do $$ begin if current_setting('t.cq') <> '0.00/0.00' then raise exception 'FALLO: cuadre de P01 (%)', current_setting('t.cq'); end if; end $$;
select 'activo_biologico_test OK' as resultado;
