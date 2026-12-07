\set ON_ERROR_STOP on
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
do $$ declare cid uuid := (select id from companies where name = 'Vieja'); got text; begin
  select string_agg(path || ' ' || name, E'\n' order by path) into got from cost_centers where company_id = cid and kind <> 'etapa';
  if got <> E'1 Vieja\n1.05 Camaronera 5\n1.05.001 CAM 05. PISCINA 01\n1.05.001.2601 CAM 05. PISCINA 01. CORRIDA 10-01-2026\n1.05.001.2605 CAM 05. PISCINA 01. CORRIDA 03-05-2026\n1.05.002 CAM 05. PISCINA 02\n1.05.002.2602 CAM 05. PISCINA 02. CORRIDA 20-03-2026\n1.05.002.2603 CAM 05. PISCINA 02. CORRIDA 01-03-2026\n1.05.003 CAM 05. PISCINA 03\n1.120 Camaronera 120\n1.120.007 CAM 120. PISCINA 07' then
    raise exception 'FALLO: recodificación:%', E'\n' || got; end if;
  if (select count(*) from cost_centers where company_id = cid and kind = 'etapa' and erp_code = path) <> 24 then raise exception 'FALLO: etapas'; end if;
  if not exists (select 1 from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.path = '1.05.001.2605.30' and m.amount = 77) then
    raise exception 'FALLO: alimento movido a 30'; end if;
  if (select string_agg(kind, ',' order by kind) from cost_coding_issues(cid)) <> 'camaronera,corrida' then
    raise exception 'FALLO: avisos (%)', (select string_agg(detail, ' | ') from cost_coding_issues(cid)); end if;
end $$;
\echo 'OK: recodificación'
