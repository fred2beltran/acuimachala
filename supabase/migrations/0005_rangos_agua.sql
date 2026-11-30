-- Rangos de alerta de calidad de agua, configurables por camaronera.
-- Los valores por defecto son referencias aproximadas; cada empresa los ajusta.
alter table public.companies
  add column oxygen_min numeric(5,2) not null default 3   check (oxygen_min >= 0),
  add column ph_min     numeric(4,2) not null default 7.5 check (ph_min between 0 and 14),
  add column ph_max     numeric(4,2) not null default 8.5 check (ph_max between 0 and 14),
  add column temp_min   numeric(4,1) not null default 26,
  add column temp_max   numeric(4,1) not null default 32,
  add constraint companies_ph_range   check (ph_min < ph_max),
  add constraint companies_temp_range check (temp_min < temp_max);

-- El admin de la camaronera puede cambiar su nombre y sus rangos (no el plan).
grant update (name, oxygen_min, ph_min, ph_max, temp_min, temp_max) on public.companies to authenticated;
