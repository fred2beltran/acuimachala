-- Fase 2 (Optimización de rendimiento PostgreSQL):
-- 1. Índices cubridores en llaves foráneas operativas/contables críticas (DB-07).
-- 2. Optimización de consultas jerárquicas sobre cost_centers para usar Index Cond sobre cost_centers_path (DB-02).
-- 3. Corrección de 4 políticas RLS auth_rls_initplan usando (select auth.uid()) (DB-03).
-- 4. Separación de políticas FOR ALL en INSERT/UPDATE/DELETE en 10 tablas para eliminar 50 alertas multiple_permissive_policies (DB-04).
-- 5. Acotado de accounting_rebuild por p_sources y exclusión de diarios ya exportados (DB-05).
-- Cero cambios en reglas de negocio o cálculos contables.

-- ============================================================================
-- 1. Índices en FKs operativas/contables críticas (DB-07)
-- ============================================================================
create index if not exists cost_movements_element_idx         on public.cost_movements (cost_element_id);
create index if not exists harvest_cost_lines_center_idx      on public.harvest_cost_lines (center_id);
create index if not exists corrida_ajuste_lineas_center_idx   on public.corrida_ajuste_lineas (center_id);
create index if not exists feed_issue_lines_cycle_idx         on public.feed_issue_lines (cycle_id);
create index if not exists feed_issue_lines_feeding_idx       on public.feed_issue_lines (feeding_id);
create index if not exists feedings_issue_line_idx            on public.feedings (issue_line_id);
create index if not exists feed_issues_warehouse_idx          on public.feed_issues (warehouse_id);
create index if not exists feed_issues_farm_idx               on public.feed_issues (farm_id);
create index if not exists prorrateo_fuentes_prorrateo_idx    on public.prorrateo_fuentes (prorrateo_id);
create index if not exists prorrateo_lineas_center_idx        on public.prorrateo_lineas (center_id);
create index if not exists prorrateo_lineas_cycle_idx         on public.prorrateo_lineas (cycle_id);
create index if not exists prorrateo_lineas_issue_line_idx    on public.prorrateo_lineas (issue_line_id);
create index if not exists bio_transfers_farm_idx             on public.bio_transfers (farm_id);
create index if not exists prorrateos_farm_idx                on public.prorrateos (farm_id);
create index if not exists stock_movements_warehouse_idx      on public.stock_movements (warehouse_id);
create index if not exists stock_movements_issue_idx          on public.stock_movements (issue_id);
create index if not exists stock_movements_line_idx           on public.stock_movements (line_id);
create index if not exists erp_cost_changes_issue_idx         on public.erp_cost_changes (issue_id);
create index if not exists erp_cost_changes_issue_line_idx    on public.erp_cost_changes (issue_line_id);
create index if not exists erp_cost_changes_cycle_idx         on public.erp_cost_changes (cycle_id);
create index if not exists valuaciones_nic41_reverses_idx     on public.valuaciones_nic41 (reverses_id);
create index if not exists expenses_category_idx              on public.expenses (category_id);
create index if not exists expenses_supplier_idx              on public.expenses (supplier_id);
create index if not exists cycles_larvae_warehouse_idx        on public.cycles (larvae_warehouse_id);
create index if not exists warehouses_farm_idx                on public.warehouses (farm_id);

-- ============================================================================
-- 2. Consultas jerárquicas de cost_centers con Index Cond sobre cost_centers_path (DB-02)
-- ============================================================================
-- En text_pattern_ops, ASCII '.' (46) < '/' (47): el rango [path, path || '/') acota
-- el B-tree a únicamente el nodo y sus descendientes en O(log N + K), manteniendo
-- el predicado exacto (c.path = k.path OR c.path LIKE k.path || '.%').

create or replace function public.corrida_saldos(cyid uuid, upto date, h_id uuid, aj_id uuid)
returns table(stage text, saldo numeric)
language sql
stable security definer
set search_path = public, pg_temp
as $$
  with k as (select c.id, c.company_id, c.path from public.cost_centers c where c.cycle_id = cyid),
  st as (select c.id, c.code from public.cost_centers c join k on c.parent_id = k.id where c.kind = 'etapa'),
  h0 as (select date, created_at, id from public.harvests where id = h_id),
  x as (
    select coalesce(st.code, '30') as stage, m.amount
      from public.cost_movements m
      join public.cost_centers c on c.id = m.cost_center_id
      join k on c.company_id = k.company_id
            and c.path ~>=~ k.path
            and c.path ~<~ (k.path || '/')
            and (c.path = k.path or c.path like k.path || '.%')
      left join st on st.id = c.id
     where upto is null or m.date <= upto
    union all
    select l.stage, -l.amount
      from public.harvest_cost_lines l join public.harvests h on h.id = l.harvest_id
     where h.cycle_id = cyid and h.voided_at is null and not h.legacy and l.stage <> 'cif'
       and h.id is distinct from h_id
       and (h_id is null or (h.date, h.created_at, h.id) < (select h0.date, h0.created_at, h0.id from h0))
    union all
    select l.stage, -l.amount
      from public.corrida_ajuste_lineas l join public.corrida_ajustes a on a.id = l.ajuste_id
     where a.cycle_id = cyid and a.status = 'activo' and a.id is distinct from aj_id
       and (upto is null or a.date <= upto)
  )
  select x.stage, sum(x.amount) from x group by x.stage order by x.stage
$$;

create or replace function public.cuadre_corridas(p_cycles uuid[])
returns table(
  cycle_id uuid, cargado numeric, por_elemento jsonb, a_cosechas numeric,
  mortalidad numeric, cierre numeric, saldo numeric, diario_saldo numeric,
  diarios_incompletos integer, lineas_cosecha jsonb
)
language sql
stable security definer
set search_path = public, pg_temp
as $$
  with y as (
    select y.id, y.company_id, k.id as center_id, k.path
      from public.cycles y join public.cost_centers k on k.cycle_id = y.id
     where y.id = any(p_cycles) and public.is_admin(y.company_id)
  ),
  centros as (
    select y.id as cycle_id, c.id as center_id, coalesce(c.erp_code, c.path) as code
      from y
      join public.cost_centers c
        on c.company_id = y.company_id
       and c.path ~>=~ y.path
       and c.path ~<~ (y.path || '/')
       and (c.path = y.path or c.path like y.path || '.%')
  ),
  mov_raw as (
    select ce.cycle_id, coalesce(e.code, 'SIN') as elemento, sum(m.amount) as amount
      from centros ce join public.cost_movements m on m.cost_center_id = ce.center_id
      left join public.cost_elements e on e.id = m.cost_element_id
     group by ce.cycle_id, coalesce(e.code, 'SIN')
    union all
    select h.cycle_id, 'CIF' as elemento, sum(l.amount) as amount
      from public.harvests h join public.harvest_cost_lines l on l.harvest_id = h.id
     where h.cycle_id = any(p_cycles) and h.voided_at is null and not h.legacy and l.stage = 'cif'
     group by h.cycle_id
    having sum(l.amount) <> 0
  ),
  mov as (
    select cycle_id, elemento, sum(amount) as amount from mov_raw group by 1, 2
  ),
  cos as (
    select h.cycle_id, h.id as harvest_id, sum(l.amount) as amount
      from public.harvests h join public.harvest_cost_lines l on l.harvest_id = h.id
     where h.cycle_id = any(p_cycles) and h.voided_at is null and not h.legacy
     group by h.cycle_id, h.id
  ),
  aj as (
    select a.cycle_id, a.kind, sum(l.amount) as amount
      from public.corrida_ajustes a join public.corrida_ajuste_lineas l on l.ajuste_id = a.id
     where a.cycle_id = any(p_cycles) and a.status = 'activo'
     group by a.cycle_id, a.kind
  ),
  fuera as (
    select y.id as cycle_id, unnest(array[a.entero, a.cola, a.mortality, coalesce(a.close, '')]) as cuenta
      from y, lateral public.harvest_accounts(y.company_id) a
  ),
  dia as (
    select y.id as cycle_id,
           sum(l.debit - l.credit) filter (where l.account_code is not null
             and l.account_code not in (select f.cuenta from fuera f where f.cycle_id = y.id)) as saldo,
           count(distinct e.id) filter (where e.status = 'incompleto')::int as incompletos
      from y
      join public.accounting_entry_lines l on l.company_id = y.company_id
       and l.cost_center_code in (select ce.code from centros ce where ce.cycle_id = y.id)
      join public.accounting_entries e on e.id = l.entry_id and e.status <> 'anulado'
     group by y.id
  )
  select y.id,
         coalesce((select sum(amount) from mov where mov.cycle_id = y.id), 0),
         coalesce((select jsonb_object_agg(elemento, round(amount, 2)) from mov where mov.cycle_id = y.id), '{}'::jsonb),
         coalesce((select sum(amount) from cos where cos.cycle_id = y.id), 0),
         coalesce((select sum(amount) from aj where aj.cycle_id = y.id and aj.kind = 'mortalidad'), 0),
         coalesce((select sum(amount) from aj where aj.cycle_id = y.id and aj.kind = 'cierre'), 0),
         coalesce((select sum(s.saldo) from public.corrida_saldos(y.id, null, null, null) s), 0),
         coalesce((select dia.saldo from dia where dia.cycle_id = y.id), 0),
         coalesce((select dia.incompletos from dia where dia.cycle_id = y.id), 0),
         coalesce((select jsonb_object_agg(cos.harvest_id, round(cos.amount, 2)) from cos where cos.cycle_id = y.id), '{}'::jsonb)
    from y
$$;

create or replace function public.cycles_ledger_cost(p_cycles uuid[])
returns table(cycle_id uuid, total numeric)
language sql
stable security definer
set search_path = public, pg_temp
as $$
  select y.id,
         coalesce((
           select sum(m.amount)
             from public.cost_centers c
             join public.cost_movements m on m.cost_center_id = c.id
            where c.company_id = y.company_id
              and c.path ~>=~ k.path
              and c.path ~<~ (k.path || '/')
              and (c.path = k.path or c.path like k.path || '.%')
         ), 0)
         + coalesce((
           select sum(l.amount)
             from public.harvests h
             join public.harvest_cost_lines l on l.harvest_id = h.id
            where h.cycle_id = y.id and h.voided_at is null and not h.legacy and l.stage = 'cif'
         ), 0)
    from public.cycles y
    join public.cost_centers k on k.cycle_id = y.id
   where y.id = any(p_cycles)
     and public.is_member(y.company_id)
$$;

create or replace function public.cycle_accumulated_cost(cyid uuid)
returns numeric
language sql
stable security definer
set search_path = public, pg_temp
as $$
  select coalesce(sum(m.amount), 0)
    from public.cost_centers k
    join public.cost_centers c
      on c.company_id = k.company_id
     and c.path ~>=~ k.path
     and c.path ~<~ (k.path || '/')
     and (c.path = k.path or c.path like k.path || '.%')
    join public.cost_movements m on m.cost_center_id = c.id
   where k.cycle_id = cyid
$$;

create or replace function public.cycle_indirect_cost(p_cycle uuid)
returns numeric
language plpgsql
stable security definer
set search_path = public, pg_temp
as $$
declare cid uuid; corrida record; total numeric;
begin
  select company_id into cid from public.cycles where id = p_cycle;
  if cid is null or not public.is_member(cid) then return 0; end if;
  select id, path into corrida from public.cost_centers where cycle_id = p_cycle;
  if corrida.id is null then return 0; end if;
  select coalesce(sum(m.amount), 0) into total
    from public.cost_movements m
    join public.cost_centers c on c.id = m.cost_center_id
   where m.company_id = cid
     and c.company_id = cid
     and m.source_type = 'prorrateo'
     and c.path ~>=~ corrida.path
     and c.path ~<~ (corrida.path || '/')
     and (c.path = corrida.path or c.path like corrida.path || '.%');
  return total;
end $$;

create or replace function public.cycles_indirect_cost(p_cycles uuid[])
returns table(cycle_id uuid, total numeric)
language sql
stable security definer
set search_path = public, pg_temp
as $$
  select y.id,
         coalesce((
           select sum(m.amount)
             from public.cost_movements m
             join public.cost_centers c on c.id = m.cost_center_id
            where m.company_id = y.company_id
              and c.company_id = y.company_id
              and m.source_type = 'prorrateo'
              and c.path ~>=~ cc.path
              and c.path ~<~ (cc.path || '/')
              and (c.path = cc.path or c.path like cc.path || '.%')
         ), 0)
    from public.cycles y
    join public.cost_centers cc on cc.cycle_id = y.id
   where y.id = any(p_cycles)
     and public.is_member(y.company_id)
$$;

create or replace function public.farm_cif_saldos(cid uuid, fid uuid, upto date, skip_hid uuid)
returns table(center_id uuid, saldo numeric)
language sql
stable security definer
set search_path = public, pg_temp
as $$
  with h0 as (select date, created_at, id from public.harvests where id = skip_hid),
  cif_centers as (
    select c.id
      from public.cost_centers f
      join public.cost_centers c on c.company_id = f.company_id
       and c.path ~>=~ (f.path || '.90')
       and c.path ~<~ (f.path || '.91')
       and c.path like f.path || '.90%'
       and split_part(substr(c.path, length(f.path) + 2), '.', 1) between '901' and '905'
     where f.company_id = cid and f.farm_id = fid
  ),
  x as (
    select m.cost_center_id as center_id, m.amount
      from public.cost_movements m
      join cif_centers c on c.id = m.cost_center_id
     where m.company_id = cid and (upto is null or m.date <= upto)
    union all
    select l.center_id, -l.amount
      from public.harvest_cost_lines l
      join public.harvests h on h.id = l.harvest_id
      join cif_centers c on c.id = l.center_id
     where h.company_id = cid and h.voided_at is null and not h.legacy and l.stage = 'cif'
       and h.id is distinct from skip_hid
       and (skip_hid is null or (h.date, h.created_at, h.id) < (select h0.date, h0.created_at, h0.id from h0))
       and (upto is null or h.date <= upto)
  )
  select x.center_id, round(sum(x.amount), 2) as saldo
    from x
   group by x.center_id
  having round(sum(x.amount), 2) <> 0
   order by x.center_id
$$;

-- ============================================================================
-- 3. Corrección de 4 políticas auth_rls_initplan (DB-03)
-- ============================================================================
drop policy if exists feedings_modify on public.feedings;
create policy feedings_modify on public.feedings
  for update
  using (
    public.is_admin(company_id)
    or (
      public.is_member(company_id)
      and created_by = (select auth.uid())
      and created_at > (now() - interval '2 days')
    )
  )
  with check (public.is_member(company_id));

drop policy if exists samplings_modify on public.samplings;
create policy samplings_modify on public.samplings
  for update
  using (
    public.is_admin(company_id)
    or (
      public.is_member(company_id)
      and created_by = (select auth.uid())
      and created_at > (now() - interval '2 days')
    )
  )
  with check (public.is_member(company_id));

drop policy if exists water_modify on public.water_readings;
create policy water_modify on public.water_readings
  for update
  using (
    public.is_admin(company_id)
    or (
      public.is_member(company_id)
      and created_by = (select auth.uid())
      and created_at > (now() - interval '2 days')
    )
  )
  with check (public.is_member(company_id));

drop policy if exists platform_admins_self on public.platform_admins;
create policy platform_admins_self on public.platform_admins
  for select
  using (user_id = (select auth.uid()));

-- ============================================================================
-- 4. Separación de políticas FOR ALL en 10 tablas (DB-04)
--    Cada tabla conserva *_select (is_member) y separa escritura admin en
--    INSERT / UPDATE / DELETE, evitando evaluación duplicada en cada SELECT.
-- ============================================================================

-- cost_categories
drop policy if exists cost_categories_admin on public.cost_categories;
drop policy if exists cost_categories_insert on public.cost_categories;
drop policy if exists cost_categories_update on public.cost_categories;
drop policy if exists cost_categories_delete on public.cost_categories;
create policy cost_categories_insert on public.cost_categories for insert with check (public.is_admin(company_id));
create policy cost_categories_update on public.cost_categories for update using (public.is_admin(company_id)) with check (public.is_admin(company_id));
create policy cost_categories_delete on public.cost_categories for delete using (public.is_admin(company_id));

-- cycles
drop policy if exists cycles_write on public.cycles;
drop policy if exists cycles_insert on public.cycles;
drop policy if exists cycles_update on public.cycles;
drop policy if exists cycles_delete on public.cycles;
create policy cycles_insert on public.cycles for insert with check (public.is_admin(company_id));
create policy cycles_update on public.cycles for update using (public.is_admin(company_id)) with check (public.is_admin(company_id));
create policy cycles_delete on public.cycles for delete using (public.is_admin(company_id));

-- farms
drop policy if exists farms_write on public.farms;
drop policy if exists farms_insert on public.farms;
drop policy if exists farms_update on public.farms;
drop policy if exists farms_delete on public.farms;
create policy farms_insert on public.farms for insert with check (public.is_admin(company_id));
create policy farms_update on public.farms for update using (public.is_admin(company_id)) with check (public.is_admin(company_id));
create policy farms_delete on public.farms for delete using (public.is_admin(company_id));

-- growth_reference
drop policy if exists growth_reference_admin on public.growth_reference;
drop policy if exists growth_reference_insert on public.growth_reference;
drop policy if exists growth_reference_update on public.growth_reference;
drop policy if exists growth_reference_delete on public.growth_reference;
create policy growth_reference_insert on public.growth_reference for insert with check (public.is_admin(company_id));
create policy growth_reference_update on public.growth_reference for update using (public.is_admin(company_id)) with check (public.is_admin(company_id));
create policy growth_reference_delete on public.growth_reference for delete using (public.is_admin(company_id));

-- inventory_settings
drop policy if exists inventory_settings_admin on public.inventory_settings;
drop policy if exists inventory_settings_insert on public.inventory_settings;
drop policy if exists inventory_settings_update on public.inventory_settings;
drop policy if exists inventory_settings_delete on public.inventory_settings;
create policy inventory_settings_insert on public.inventory_settings for insert with check (public.is_admin(company_id));
create policy inventory_settings_update on public.inventory_settings for update using (public.is_admin(company_id)) with check (public.is_admin(company_id));
create policy inventory_settings_delete on public.inventory_settings for delete using (public.is_admin(company_id));

-- memberships
drop policy if exists memberships_admin on public.memberships;
drop policy if exists memberships_insert on public.memberships;
drop policy if exists memberships_update on public.memberships;
drop policy if exists memberships_delete on public.memberships;
create policy memberships_insert on public.memberships for insert with check (public.is_admin(company_id));
create policy memberships_update on public.memberships for update using (public.is_admin(company_id)) with check (public.is_admin(company_id));
create policy memberships_delete on public.memberships for delete using (public.is_admin(company_id));

-- ponds
drop policy if exists ponds_write on public.ponds;
drop policy if exists ponds_insert on public.ponds;
drop policy if exists ponds_update on public.ponds;
drop policy if exists ponds_delete on public.ponds;
create policy ponds_insert on public.ponds for insert with check (public.is_admin(company_id));
create policy ponds_update on public.ponds for update using (public.is_admin(company_id)) with check (public.is_admin(company_id));
create policy ponds_delete on public.ponds for delete using (public.is_admin(company_id));

-- product_accounts
drop policy if exists product_accounts_admin on public.product_accounts;
drop policy if exists product_accounts_insert on public.product_accounts;
drop policy if exists product_accounts_update on public.product_accounts;
drop policy if exists product_accounts_delete on public.product_accounts;
create policy product_accounts_insert on public.product_accounts for insert with check (public.is_admin(company_id));
create policy product_accounts_update on public.product_accounts for update using (public.is_admin(company_id)) with check (public.is_admin(company_id));
create policy product_accounts_delete on public.product_accounts for delete using (public.is_admin(company_id));

-- suppliers
drop policy if exists suppliers_admin on public.suppliers;
drop policy if exists suppliers_insert on public.suppliers;
drop policy if exists suppliers_update on public.suppliers;
drop policy if exists suppliers_delete on public.suppliers;
create policy suppliers_insert on public.suppliers for insert with check (public.is_admin(company_id));
create policy suppliers_update on public.suppliers for update using (public.is_admin(company_id)) with check (public.is_admin(company_id));
create policy suppliers_delete on public.suppliers for delete using (public.is_admin(company_id));

-- warehouses
drop policy if exists warehouses_admin on public.warehouses;
drop policy if exists warehouses_insert on public.warehouses;
drop policy if exists warehouses_update on public.warehouses;
drop policy if exists warehouses_delete on public.warehouses;
create policy warehouses_insert on public.warehouses for insert with check (public.is_admin(company_id));
create policy warehouses_update on public.warehouses for update using (public.is_admin(company_id)) with check (public.is_admin(company_id));
create policy warehouses_delete on public.warehouses for delete using (public.is_admin(company_id));

-- ============================================================================
-- 5. Acotar accounting_rebuild por p_sources y omitir diarios ya exportados (DB-05)
-- ============================================================================
-- Se reemplaza la firma de 3 argumentos por una única firma de 4 argumentos con
-- default null para evitar ambigüedad de sobrecarga en PostgREST y mantener
-- compatibilidad total con llamadas existentes { cid, d1, d2 }.

drop function if exists public.accounting_rebuild(uuid, date, date);

create or replace function public.accounting_rebuild(
  cid uuid,
  d1 date,
  d2 date,
  p_sources text[] default null
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare r record; n int := 0;
begin
  if not public.is_admin(cid) then
    raise exception 'Solo la administración puede generar diarios' using errcode = '42501';
  end if;

  if p_sources is null or 'descargo' = any(p_sources) then
    for r in
      select fi.id
        from public.feed_issues fi
       where fi.company_id = cid
         and fi.date between d1 and d2
         and fi.status <> 'borrador'
         and not exists (
           select 1 from public.accounting_entries ae
            where ae.company_id = cid and ae.source = 'descargo' and ae.source_id = fi.id and ae.exported_at is not null
         )
       order by fi.date, fi.doc_number
    loop
      perform public.accounting_build_descargo(r.id); n := n + 1;
    end loop;
  end if;

  if p_sources is null or 'siembra' = any(p_sources) then
    for r in
      select y.id
        from public.cycles y
       where y.company_id = cid
         and y.stocking_date between d1 and d2
         and y.larvae_item_code is not null
         and not exists (
           select 1 from public.accounting_entries ae
            where ae.company_id = cid and ae.source = 'siembra' and ae.source_id = y.id and ae.exported_at is not null
         )
    loop
      perform public.accounting_build_siembra(r.id); n := n + 1;
    end loop;
  end if;

  if p_sources is null or 'transferencia' = any(p_sources) then
    for r in
      select bt.id
        from public.bio_transfers bt
       where bt.company_id = cid
         and bt.date between d1 and d2
         and not exists (
           select 1 from public.accounting_entries ae
            where ae.company_id = cid and ae.source = 'transferencia' and ae.source_id = bt.id and ae.exported_at is not null
         )
       order by bt.date, bt.doc_number
    loop
      perform public.accounting_build_transfer(r.id); n := n + 1;
    end loop;
  end if;

  if p_sources is null or 'prorrateo' = any(p_sources) then
    for r in
      select pr.id
        from public.prorrateos pr
       where pr.company_id = cid
         and pr.date between d1 and d2
         and not exists (
           select 1 from public.accounting_entries ae
            where ae.company_id = cid and ae.source = 'prorrateo' and ae.source_id = pr.id and ae.exported_at is not null
         )
       order by pr.date, pr.doc_number
    loop
      perform public.accounting_build_prorrateo(r.id); n := n + 1;
    end loop;
  end if;

  if p_sources is null or 'cosecha' = any(p_sources) then
    for r in
      select h.id
        from public.harvests h
       where h.company_id = cid
         and h.date between d1 and d2
         and (not h.legacy or h.voided_at is not null)
         and not exists (
           select 1 from public.accounting_entries ae
            where ae.company_id = cid and ae.source = 'cosecha' and ae.source_id = h.id and ae.exported_at is not null
         )
       order by h.date, h.created_at
    loop
      perform public.accounting_build_harvest(r.id); n := n + 1;
    end loop;
  end if;

  if p_sources is null or 'ajuste_corrida' = any(p_sources) then
    for r in
      select y.id
        from public.cycles y
       where y.company_id = cid
         and y.closed_at between d1 and d2
    loop
      perform public.corrida_cierre(r.id); n := n + 1;
    end loop;

    for r in
      select ca.id
        from public.corrida_ajustes ca
       where ca.company_id = cid
         and ca.date between d1 and d2
         and not exists (
           select 1 from public.accounting_entries ae
            where ae.company_id = cid and ae.source = 'ajuste_corrida' and ae.source_id = ca.id and ae.exported_at is not null
         )
    loop
      perform public.accounting_build_ajuste(r.id); n := n + 1;
    end loop;
  end if;

  if p_sources is null or 'valor_razonable' = any(p_sources) then
    for r in
      select v.id
        from public.valuaciones_nic41 v
       where v.company_id = cid
         and v.date between d1 and d2
         and not exists (
           select 1 from public.accounting_entries ae
            where ae.company_id = cid and ae.source = 'valor_razonable' and ae.source_id = v.id and ae.exported_at is not null
         )
       order by v.date, v.doc_number
    loop
      perform public.accounting_build_valor_razonable(r.id); n := n + 1;
    end loop;
  end if;

  return n;
end $$;

revoke all on function public.accounting_rebuild(uuid, date, date, text[]) from public, anon;
grant execute on function public.accounting_rebuild(uuid, date, date, text[]) to authenticated;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version, name) values ('0068', 'indices_rls_performance') on conflict (version) do nothing;
