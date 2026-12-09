-- 0044: el costo de los descargos y siembras lo manda el ERP (Freddy, 2026-12-09).
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0043. No borra datos y se puede repetir.
--
-- El proceso de costo promedio del ERP REESCRIBE el costo de las líneas saedmov (dmov_cun_dmov, dmov_cost_pro) y el
-- total del egreso (minv_tot_minv) cuando hay una devolución, una modificación de movimientos o una anulación (no tiene
-- horario fijo). Solo recalcula los egresos en estado '1' (pendientes de contabilizar): uno contabilizado en el ERP ya
-- no cambia, así que la app lo revisa una última vez y deja de releerlo (cost_final_at). La app relee el costo de los egresos que grabó
-- (agente 1.7, /v1/costos-movimientos) y, si cambió:
--   - descargo: costo unitario y subtotal de la línea, total del descargo, registro de alimento o insumo (costo de la
--     etapa de la corrida), kardex de la app, prorrateo vigente de la línea (reparto, costos por corrida y su diario)
--     y diario del descargo;
--   - siembra: costo unitario y costo de larva de la corrida (etapa 20) y diario de la siembra.
-- Cada cambio queda en erp_cost_changes con el costo anterior y el nuevo.
-- No se recalcula (queda como ALERTA para la administración) si el mes está cerrado, si el diario del movimiento o
-- del prorrateo ya se exportó, si la corrida ya se cerró o si el movimiento ya no está «Grabado» en la app.

-- Historial del descargo: «Costo del ERP» (antes de 0044 no existía esa acción).
alter table public.record_history drop constraint if exists record_history_action_check;
alter table public.record_history add constraint record_history_action_check
  check (action in ('editar', 'anular', 'reactivar', 'crear', 'confirmar', 'contabilizar', 'costo_erp'));

alter table public.inventory_settings add column if not exists erp_cost_checked_at timestamptz;   -- última relectura
alter table public.erp_inventory_sync add column if not exists cost_checked_at timestamptz;
alter table public.erp_inventory_sync add column if not exists cost_changed_at timestamptz;
alter table public.erp_inventory_sync add column if not exists cost_alert text;
alter table public.erp_inventory_sync add column if not exists cost_final_at timestamptz;              -- contabilizado en el ERP: ya no se relee                     -- por qué no se recalculó

create table if not exists public.erp_cost_changes (
  id             uuid primary key default gen_random_uuid(),
  company_id     uuid not null references public.companies(id) on delete cascade,
  sync_id        uuid not null references public.erp_inventory_sync(id) on delete cascade,
  source         text not null check (source in ('descargo', 'siembra')),
  issue_id       uuid references public.feed_issues(id) on delete cascade,
  issue_line_id  uuid references public.feed_issue_lines(id) on delete cascade,
  cycle_id       uuid references public.cycles(id) on delete cascade,
  erp_line       int,
  item_code      text not null,
  item_name      text,
  qty            numeric(14,3),
  old_unit_cost  numeric(14,6),
  new_unit_cost  numeric(14,6) not null,
  old_amount     numeric(14,2),
  new_amount     numeric(14,2),
  status         text not null check (status in ('aplicado', 'alerta')),
  reason         text,
  detected_at    timestamptz not null default now(),
  detected_by    uuid references auth.users(id) on delete set null default auth.uid()
);
create index if not exists erp_cost_changes_company on public.erp_cost_changes(company_id, detected_at desc);
create index if not exists erp_cost_changes_sync on public.erp_cost_changes(sync_id);
-- Una alerta no se repite en cada relectura mientras el costo del ERP sea el mismo.
create unique index if not exists erp_cost_changes_alerta on public.erp_cost_changes(sync_id, coalesce(erp_line, 0), new_unit_cost) where status = 'alerta';

alter table public.erp_cost_changes enable row level security;
drop policy if exists erp_cost_changes_select on public.erp_cost_changes;
create policy erp_cost_changes_select on public.erp_cost_changes for select using (public.is_admin(company_id));
revoke all on public.erp_cost_changes from anon;
grant select on public.erp_cost_changes to authenticated;

-- Egresos de la app que siguen en el ERP (no anulados), para releer su costo. Los más recientes primero.
create or replace function public.erp_inv_cost_targets(p_company uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('sync_id', s.id, 'transaccion', coalesce(s.erp_tran, 'C001'),
                                               'num_comp', s.erp_num_comp, 'referencia', s.reference) order by s.created_at desc), '[]'::jsonb)
    from (select * from public.erp_inventory_sync x
           where x.company_id = p_company and public.is_admin(p_company)
             and x.status in ('enviado', 'existia') and x.erp_voided_at is null
             and x.erp_num_comp is not null and x.reference is not null and x.cost_final_at is null
           order by x.created_at desc limit 500) s
$$;

-- Vuelve a repartir un prorrateo vigente con el valor nuevo de sus líneas (mismos pesos) y rehace sus costos y su diario.
create or replace function public.erp_cost_reprorate(pid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare t public.prorrateos; f record; amts numeric[]; ids uuid[]; i int; el uuid;
begin
  select * into t from public.prorrateos where id = pid;
  if not found or t.status <> 'aplicado' then return; end if;
  el := (select id from public.cost_elements where company_id = t.company_id and code = 'INSUM');
  for f in select s.id, s.issue_line_id, l.subtotal from public.prorrateo_fuentes s join public.feed_issue_lines l on l.id = s.issue_line_id
            where s.prorrateo_id = pid and s.active and s.amount is distinct from l.subtotal loop
    update public.prorrateo_fuentes set amount = f.subtotal where id = f.id;
    select array_agg(id order by cycle_id), array_agg(weight order by cycle_id) into ids, amts
      from public.prorrateo_lineas where prorrateo_id = pid and issue_line_id = f.issue_line_id;
    amts := public.split_by_weight(f.subtotal, amts);
    for i in 1..coalesce(array_length(ids, 1), 0) loop
      update public.prorrateo_lineas set amount = amts[i] where id = ids[i];
    end loop;
  end loop;
  delete from public.cost_movements where company_id = t.company_id and source_type = 'prorrateo' and source_id = pid;
  insert into public.cost_movements(company_id, cost_center_id, cost_element_id, date, amount, source_type, source_id, note)
  select t.company_id, public.cost_stage(l.cycle_id, t.stage), el, t.date, l.amount, 'prorrateo', pid, 'Prorrateo de ' || i2.item_name
    from public.prorrateo_lineas l join public.feed_issue_lines i2 on i2.id = l.issue_line_id
   where l.prorrateo_id = pid and l.amount <> 0;
  update public.prorrateos set total = coalesce((select sum(amount) from public.prorrateo_fuentes where prorrateo_id = pid and active), 0) where id = pid;
  perform public.accounting_build_prorrateo(pid);
end $$;

-- Por qué un descargo no se puede recalcular (null = sí se puede).
create or replace function public.erp_cost_issue_block(h public.feed_issues) returns text
language plpgsql stable security definer set search_path = public as $$
declare r record;
begin
  if h.status <> 'confirmado' then return 'el descargo está ' || h.status || ' en la app'; end if;
  if not public.cost_period_is_open(h.company_id, h.date) then return 'el mes ' || to_char(h.date, 'MM/YYYY') || ' está cerrado'; end if;
  if exists (select 1 from public.accounting_entries where company_id = h.company_id and source = 'descargo' and source_id = h.id and exported_at is not null) then
    return 'el diario del descargo ya se exportó al ERP'; end if;
  select p.name into r from public.feed_issue_lines l join public.cycles c on c.id = l.cycle_id join public.ponds p on p.id = c.pond_id
   where l.issue_id = h.id and c.closed_at is not null limit 1;
  if found then return 'la corrida de ' || r.name || ' ya se cerró'; end if;
  select t.doc_number, t.date, (e.exported_at is not null) as exp into r
    from public.prorrateo_fuentes s join public.prorrateos t on t.id = s.prorrateo_id
    join public.feed_issue_lines l on l.id = s.issue_line_id
    left join public.accounting_entries e on e.company_id = t.company_id and e.source = 'prorrateo' and e.source_id = t.id
   where l.issue_id = h.id and s.active and (e.exported_at is not null or not public.cost_period_is_open(t.company_id, t.date)) limit 1;
  if found then
    return 'el prorrateo PRO-' || lpad(r.doc_number::text, 6, '0') || case when r.exp then ' ya se exportó al ERP' else ' es de un mes cerrado' end;
  end if;
  return null;
end $$;

-- Por qué una siembra no se puede recalcular (null = sí se puede).
create or replace function public.erp_cost_cycle_block(c public.cycles) returns text
language plpgsql stable security definer set search_path = public as $$
begin
  if c.stocking_date is null or c.larvae_qty is null then return 'la corrida ya no tiene la siembra con larva del ERP'; end if;
  if c.closed_at is not null then return 'la corrida ya se cerró'; end if;
  if not public.cost_period_is_open(c.company_id, c.stocking_date) then return 'el mes ' || to_char(c.stocking_date, 'MM/YYYY') || ' está cerrado'; end if;
  if exists (select 1 from public.accounting_entries where company_id = c.company_id and source = 'siembra' and source_id = c.id and exported_at is not null) then
    return 'el diario de la siembra ya se exportó al ERP'; end if;
  return null;
end $$;

-- Aplica lo que leyó el agente. p_egresos = [{num_comp, referencia, encontrado, estado, lineas: [{linea, producto, cantidad, costo, total}]}].
-- Devuelve {revisados, cambiados, lineas, alertas, avisos: [texto]}.
create or replace function public.erp_inv_cost_apply(p_company uuid, p_egresos jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  e jsonb; s public.erp_inventory_sync; h public.feed_issues; c public.cycles;
  erp jsonb; app record; n int; i int; nu numeric; ou numeric; blk text; label text; mism text;
  revisados int := 0; cambiados int := 0; nlineas int := 0; alertas int := 0; avisos text[] := '{}';
  chg jsonb; prs uuid[]; pid uuid;
begin
  if not public.is_admin(p_company) then raise exception 'Solo la administración relee el costo del ERP' using errcode = '42501'; end if;
  for e in select * from jsonb_array_elements(coalesce(p_egresos, '[]'::jsonb)) loop
    select * into s from public.erp_inventory_sync
     where company_id = p_company and erp_num_comp = (e->>'num_comp')::int and reference = e->>'referencia'
       and status in ('enviado', 'existia') and erp_voided_at is null
     for update;
    if not found then continue; end if;
    revisados := revisados + 1;
    -- Contabilizado en el ERP (estado distinto de '1' y de '0'): esta es la última revisión.
    if coalesce((e->>'encontrado')::boolean, false) and trim(coalesce(e->>'estado', '')) not in ('', '0', '1') then
      update public.erp_inventory_sync set cost_final_at = now() where id = s.id;
    end if;

    if not coalesce((e->>'encontrado')::boolean, false) then
      update public.erp_inventory_sync set cost_checked_at = now(), cost_alert = 'No se encontró el comprobante ' || s.erp_num_comp || ' en el ERP' where id = s.id;
      alertas := alertas + 1; avisos := avisos || (s.reference || ': no se encontró en el ERP');
      continue;
    end if;
    if trim(coalesce(e->>'estado', '')) = '0' then
      update public.erp_inventory_sync set cost_checked_at = now(), cost_alert = 'Anulado en el ERP: anúlalo también en la app' where id = s.id;
      alertas := alertas + 1; avisos := avisos || (s.reference || ': está anulado en el ERP');
      continue;
    end if;

    -- Líneas del ERP en orden (dmov_cod_dmov) frente a las de la app en orden (line_no).
    select coalesce(jsonb_agg(x order by (x->>'linea')::int), '[]'::jsonb) into erp from jsonb_array_elements(coalesce(e->'lineas', '[]'::jsonb)) x;
    chg := '[]'::jsonb; mism := null;

    if s.source = 'descargo' then
      select * into h from public.feed_issues where id = s.issue_id for update;
      if not found then continue; end if;
      select count(*) into n from public.feed_issue_lines where issue_id = h.id;
      if n <> jsonb_array_length(erp) then
        mism := 'el ERP tiene ' || jsonb_array_length(erp) || ' líneas y la app ' || n;
      else
        i := 0;
        for app in select * from public.feed_issue_lines where issue_id = h.id order by line_no loop
          if trim(erp->i->>'producto') <> app.item_code then mism := 'la línea ' || (i + 1) || ' es de otro producto en el ERP'; exit; end if;
          nu := round((erp->i->>'costo')::numeric, 4);
          if nu is null or nu < 0 then mism := 'el ERP no tiene costo en la línea ' || (i + 1); exit; end if;
          if nu is distinct from app.unit_cost then
            chg := chg || jsonb_build_object('line_id', app.id, 'erp_line', (erp->i->>'linea')::int, 'item_code', app.item_code, 'item_name', app.item_name,
                                             'qty', app.qty, 'old', app.unit_cost, 'new', nu, 'old_amount', app.subtotal, 'new_amount', round(app.qty * nu, 2));
          end if;
          i := i + 1;
        end loop;
      end if;
      blk := case when mism is null and jsonb_array_length(chg) > 0 then public.erp_cost_issue_block(h) end;
    else
      select * into c from public.cycles where id = s.cycle_id for update;
      if not found then continue; end if;
      if jsonb_array_length(erp) <> 1 or trim(erp->0->>'producto') <> c.larvae_item_code then
        mism := 'la línea del ERP no es la larva de la siembra';
      else
        nu := round((erp->0->>'costo')::numeric, 6);
        if nu is null or nu < 0 then mism := 'el ERP no tiene costo';
        elsif round(nu, 4) is distinct from round(c.larvae_unit_cost, 4) then
          chg := jsonb_build_array(jsonb_build_object('erp_line', (erp->0->>'linea')::int, 'item_code', c.larvae_item_code, 'item_name', c.larvae_item_name,
                                   'qty', c.larvae_qty, 'old', c.larvae_unit_cost, 'new', nu, 'old_amount', c.larvae_cost, 'new_amount', round(c.larvae_qty * nu, 2)));
        end if;
      end if;
      blk := case when mism is null and jsonb_array_length(chg) > 0 then public.erp_cost_cycle_block(c) end;
    end if;

    if mism is not null then
      update public.erp_inventory_sync set cost_checked_at = now(), cost_alert = 'No se pudo comparar: ' || mism where id = s.id;
      alertas := alertas + 1; avisos := avisos || (s.reference || ': ' || mism);
      continue;
    end if;
    if jsonb_array_length(chg) = 0 then
      update public.erp_inventory_sync set cost_checked_at = now(), cost_alert = null where id = s.id;
      continue;
    end if;

    if blk is not null then
      insert into public.erp_cost_changes(company_id, sync_id, source, issue_id, issue_line_id, cycle_id, erp_line, item_code, item_name, qty,
                                          old_unit_cost, new_unit_cost, old_amount, new_amount, status, reason)
      select p_company, s.id, s.source, s.issue_id, (x->>'line_id')::uuid, s.cycle_id, (x->>'erp_line')::int, x->>'item_code', x->>'item_name', (x->>'qty')::numeric,
             (x->>'old')::numeric, (x->>'new')::numeric, (x->>'old_amount')::numeric, (x->>'new_amount')::numeric, 'alerta', 'No se recalculó: ' || blk
        from jsonb_array_elements(chg) x
      on conflict (sync_id, coalesce(erp_line, 0), new_unit_cost) where status = 'alerta' do nothing;
      update public.erp_inventory_sync set cost_checked_at = now(), cost_alert = 'El ERP cambió el costo y no se recalculó: ' || blk where id = s.id;
      alertas := alertas + 1; avisos := avisos || (s.reference || ': cambió el costo y no se recalculó (' || blk || ')');
      continue;
    end if;

    -- Recalcular.
    if s.source = 'descargo' then
      label := public.feed_issue_label(h.doc_number);
      for i in 0..jsonb_array_length(chg) - 1 loop
        update public.feed_issue_lines set unit_cost = (chg->i->>'new')::numeric where id = (chg->i->>'line_id')::uuid returning * into app;
        if app.cycle_id is not null and app.kind = 'insumo' then
          perform public.cost_sync_source(h.company_id, 'insumo', app.id, public.cost_stage(app.cycle_id, coalesce(app.phase_code, '30')),
            'INSUM', h.date, app.qty, coalesce(app.unit_name, app.unit), app.subtotal, label, app.item_name);
        elsif app.cycle_id is not null then
          perform set_config('acui.descargo', '1', true);
          update public.feedings set cost = app.subtotal where issue_line_id = app.id and voided_at is null;
          perform set_config('acui.descargo', '', true);
        end if;
        update public.stock_movements set unit_cost = app.unit_cost where line_id = app.id and kind = 'salida';
      end loop;
      update public.feed_issues set total = coalesce((select sum(subtotal) from public.feed_issue_lines where issue_id = h.id), 0) where id = h.id;
      select array_agg(distinct f.prorrateo_id) into prs from public.prorrateo_fuentes f
       where f.active and f.issue_line_id in (select (x->>'line_id')::uuid from jsonb_array_elements(chg) x);
      foreach pid in array coalesce(prs, '{}') loop perform public.erp_cost_reprorate(pid); end loop;
      perform public.accounting_build_descargo(h.id);
      perform public.feed_issue_log(h.id, 'costo_erp', jsonb_build_object('total', h.total),
        jsonb_build_object('total', (select total from public.feed_issues where id = h.id), 'lineas', chg));
    else
      update public.cycles set larvae_unit_cost = (chg->0->>'new')::numeric, larvae_cost = (chg->0->>'new_amount')::numeric where id = c.id;
    end if;

    insert into public.erp_cost_changes(company_id, sync_id, source, issue_id, issue_line_id, cycle_id, erp_line, item_code, item_name, qty,
                                        old_unit_cost, new_unit_cost, old_amount, new_amount, status)
    select p_company, s.id, s.source, s.issue_id, (x->>'line_id')::uuid, s.cycle_id, (x->>'erp_line')::int, x->>'item_code', x->>'item_name', (x->>'qty')::numeric,
           (x->>'old')::numeric, (x->>'new')::numeric, (x->>'old_amount')::numeric, (x->>'new_amount')::numeric, 'aplicado'
      from jsonb_array_elements(chg) x;
    update public.erp_inventory_sync
       set cost_checked_at = now(), cost_changed_at = now(), cost_alert = null,
           erp_total = case when s.source = 'descargo' then (select total from public.feed_issues where id = s.issue_id)
                            else (select larvae_cost from public.cycles where id = s.cycle_id) end
     where id = s.id;
    cambiados := cambiados + 1; nlineas := nlineas + jsonb_array_length(chg);
  end loop;

  update public.inventory_settings set erp_cost_checked_at = now() where company_id = p_company;
  return jsonb_build_object('revisados', revisados, 'cambiados', cambiados, 'lineas', nlineas, 'alertas', alertas, 'avisos', to_jsonb(avisos));
end $$;

revoke all on function public.erp_inv_cost_targets(uuid), public.erp_inv_cost_apply(uuid, jsonb), public.erp_cost_reprorate(uuid),
  public.erp_cost_issue_block(public.feed_issues), public.erp_cost_cycle_block(public.cycles) from public, anon;
grant execute on function public.erp_inv_cost_targets(uuid), public.erp_inv_cost_apply(uuid, jsonb) to authenticated;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version, name) values ('0044', 'costo_erp_recalculado') on conflict (version) do nothing;
