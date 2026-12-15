-- 0063: endurecimiento de seguridad en funciones SECURITY DEFINER y search_path (Fase 1 de auditoría técnica).
--
-- Hallazgos cerrados (AUDITORIA_TECNICA_COMPLETA.md · DB-01, DB-06):
-- 1. Revoca EXECUTE de PUBLIC, anon y authenticated en funciones trigger y helpers internos SECURITY DEFINER
--    que no deben ser invocables por RPC (incluyendo 3 helpers con escritura sin validación de sesión:
--    cost_ensure_farm_service, cost_seed_categories y cost_juvenile_element).
-- 2. Revoca EXECUTE de PUBLIC y anon (manteniendo authenticated) en RPCs SECURITY DEFINER de uso autenticado.
--    Se conservan en anon únicamente los 6 endpoints /api/erp/* (validan key_hash) y los 2 de registro con
--    invitación (registro_erp_conexion, registro_erp_guardar; validan p_token).
-- 3. Fija SET search_path = public en las 18 funciones que tenían search_path mutable.
--
-- Repetible y seguro: no altera lógica de negocio ni datos existentes.

do $$
declare
  sig text;
  -- Triggers y helpers internos SECURITY DEFINER: nunca se invocan por PostgREST RPC.
  internal_fns text[] := array[
    'public.accounting_on_cycle()',
    'public.accounting_on_cycle_close()',
    'public.accounting_on_feed_issue()',
    'public.accounting_on_harvest()',
    'public.check_expense_company()',
    'public.check_same_company()',
    'public.cost_categories_on_company()',
    'public.cost_movements_precria_lock()',
    'public.cost_on_feed_issue_void()',
    'public.enforce_pond_limit()',
    'public.erp_cc_on_center()',
    'public.erp_inv_on_cycle()',
    'public.erp_inv_on_harvest()',
    'public.erp_inv_on_issue()',
    'public.harvests_erp_rules()',
    'public.harvests_rules()',
    'public.keep_one_admin()',
    'public.record_control()',
    'public.record_log()',
    'public.alloc_last_day(uuid, date, date)',
    'public.cost_ensure_farm_service(uuid, text)',
    'public.cost_farm_service(uuid, text)',
    'public.cost_juvenile_element(uuid)',
    'public.cost_period_is_open(uuid, date)',
    'public.cost_pick_pond_number(uuid, uuid, text, text)',
    'public.cost_seed_categories(uuid)',
    'public.cycle_is_precria(uuid)',
    'public.effective_pond_limit(uuid)'
  ];
  -- RPCs SECURITY DEFINER exclusivos de usuarios autenticados (no anon).
  auth_only_fns text[] := array[
    'public.accept_invitations()',
    'public.accounting_rebuild(uuid, date, date)',
    'public.approve_journal_batch(uuid)',
    'public.close_cost_period(uuid, date)',
    'public.create_company(text)',
    'public.create_journal_batch(uuid, date, text, jsonb)',
    'public.cycle_indirect_cost(uuid)',
    'public.cycles_indirect_cost(uuid[])',
    'public.cycles_transfer_cost(uuid[])',
    'public.erp_journal_next_part(uuid, text, text)',
    'public.farm_active_cycles(uuid, date)',
    'public.fill_erp_codes(uuid)',
    'public.is_admin(uuid)',
    'public.is_member(uuid)',
    'public.is_platform_admin()',
    'public.mark_journal_batch_posted(uuid, text)',
    'public.platform_companies()',
    'public.record_payment(uuid, text, numeric, date, text, text)',
    'public.reopen_cost_period(uuid, date)',
    'public.reset_journal_batch(uuid)'
  ];
  -- Funciones con search_path mutable.
  mutable_sp_fns text[] := array[
    'public.cost_code(text)',
    'public.cost_default_phase(text)',
    'public.cost_expense_element(text)',
    'public.cost_movements_no_manual()',
    'public.cost_period(date)',
    'public.cost_pond_code(text)',
    'public.cost_service_code(text)',
    'public.cost_service_name(text)',
    'public.cost_stage_label(text, text, text)',
    'public.cost_upper_plain(text)',
    'public.expenses_no_manual()',
    'public.feed_issue_label(integer)',
    'public.feedings_issue_guard()',
    'public.feedings_only_from_issue()',
    'public.feedings_phase_30()',
    'public.fmt_qty(numeric)',
    'public.harvest_label(integer)',
    'public.split_by_weight(numeric, numeric[])'
  ];
begin
  foreach sig in array internal_fns loop
    if to_regprocedure(sig) is not null then
      execute format('revoke all on function %s from public', sig);
      if exists (select 1 from pg_roles where rolname = 'anon') then
        execute format('revoke execute on function %s from anon', sig);
      end if;
      if exists (select 1 from pg_roles where rolname = 'authenticated') then
        execute format('revoke execute on function %s from authenticated', sig);
      end if;
    end if;
  end loop;

  foreach sig in array auth_only_fns loop
    if to_regprocedure(sig) is not null then
      execute format('revoke all on function %s from public', sig);
      if exists (select 1 from pg_roles where rolname = 'anon') then
        execute format('revoke execute on function %s from anon', sig);
      end if;
      if exists (select 1 from pg_roles where rolname = 'authenticated') then
        execute format('grant execute on function %s to authenticated', sig);
      end if;
    end if;
  end loop;

  foreach sig in array mutable_sp_fns loop
    if to_regprocedure(sig) is not null then
      execute format('alter function %s set search_path = public', sig);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version, name) values ('0063', 'hardening_rpc_search_path') on conflict (version) do nothing;
