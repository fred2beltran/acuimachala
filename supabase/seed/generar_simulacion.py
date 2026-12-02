#!/usr/bin/env python3
"""Genera la simulación "Camaronera Demo" (5 piscinas en distintas etapas).

Uso:  python3 supabase/seed/generar_simulacion.py
Escribe simulacion_5_piscinas.sql (para el SQL Editor de Supabase) y un resumen
CSV por piscina. Los parámetros salen del análisis del sector (ver
docs/simulacion-sector-camaronero.md); cambie los supuestos aquí y vuelva a correr.
Determinista: la misma semilla produce siempre los mismos datos.
"""
import csv, math, random, uuid
from datetime import date, timedelta
from pathlib import Path

HOY = date(2026, 11, 30)          # fecha de corte de la simulación
SEMILLA = 2026
random.seed(SEMILLA)
OUT = Path(__file__).resolve().parent
NS = uuid.UUID("6f1c2b1e-0000-4000-8000-0000000a0a00")  # ids estables
uid = lambda *k: str(uuid.uuid5(NS, "/".join(map(str, k))))

# ---------------------------------------------------------------- supuestos ---
DENSIDAD_M2 = 12            # camarones/m² (rango sector 8–20; semi-intensivo 10–15)
PESO_SIEMBRA_G = 0.01       # PL12 siembra directa
PRECIO_LARVA_MILLAR = 2.20  # USD por mil PL (supuesto, ver documento)
SUP_FINAL = 0.64            # supervivencia a 117 días
# Balanceado (USD/kg, puesto en finca, supuesto): inicial 40 % los primeros 30 días, engorde 35 % luego
BAL_INICIAL = ("Inicial 40% proteína", 1.55)
BAL_ENGORDE = ("Engorde 35% proteína", 1.05)
# Gastos operativos por ha·día (USD)
MANO_OBRA_HA_DIA = 3.20     # SBU 2026 USD 482 + beneficios ≈ USD 690/mes; 1 trabajador por ~7 ha
COMBUSTIBLE_HA_DIA = 3.10   # bombeo diésel (recambio ~10 %/día)
INSUMOS_HA_DIA = 1.60       # probióticos, cal, fertilizante, melaza
ENERGIA_KWH_HA_DIA = 14.0   # aireación nocturna desde día 40 (~3 HP/ha × 6 h)
TARIFA_KWH = 0.29           # USD/kWh (pliego AV oct–dic 2026)
PREP_HA = 95.0              # preparación de piscina antes de sembrar (secado, encalado, filtros) USD/ha
# Precio a pie de finca, camarón entero, USD/lb según gramaje (interpolado)
PRECIOS = [(10, 0.82), (12, 0.91), (15, 1.02), (18, 1.14), (20, 1.22), (22, 1.29), (25, 1.38), (28, 1.45), (33, 1.54)]
COMPRADOR = "Empacadora (simulada)"


def peso(d: float) -> float:
    """Peso medio (g) a d días de cultivo: exponencial hasta 2,5 g a los 30 días,
    luego ~1,8 g/semana con leve desaceleración."""
    if d <= 30:
        return PESO_SIEMBRA_G * math.exp(math.log(2.5 / PESO_SIEMBRA_G) * d / 30)
    t = d - 30
    return 2.5 + 0.275 * t - 0.00012 * t * t


def supervivencia(d: float) -> float:
    """Mortalidad concentrada en las primeras semanas."""
    k = 30.0
    return 1 - (1 - SUP_FINAL) * (1 - math.exp(-d / k)) / (1 - math.exp(-117 / k))


def tasa_alimento(w: float) -> float:
    """% de biomasa por día según peso (tabla típica de engorde)."""
    tabla = [(0.01, 0.30), (0.5, 0.15), (1, 0.10), (3, 0.06), (5, 0.045), (10, 0.034), (15, 0.028), (20, 0.024), (25, 0.021)]
    for (w0, r0), (w1, r1) in zip(tabla, tabla[1:]):
        if w <= w1:
            return r0 + (r1 - r0) * (w - w0) / (w1 - w0)
    return tabla[-1][1]


def precio_lb(w: float) -> float:
    for (w0, p0), (w1, p1) in zip(PRECIOS, PRECIOS[1:]):
        if w <= w1:
            return round(p0 + (p1 - p0) * (max(w, w0) - w0) / (w1 - w0), 2)
    return PRECIOS[-1][1]


LB = 453.592
# nombre, ha, fecha de siembra, etapa, cosechas [(día, fracción de la población)]
PISCINAS = [
    ("PS-01", 6.5, HOY - timedelta(days=9),   "Recién sembrada", []),
    ("PS-02", 8.0, HOY - timedelta(days=35),  "Engorde temprano", []),
    ("PS-03", 7.2, HOY - timedelta(days=63),  "Engorde medio", []),
    ("PS-04", 9.0, HOY - timedelta(days=98),  "Precosecha", [(92, 0.30)]),      # raleo ya hecho
    ("PS-05", 6.0, date(2026, 7, 21),         "Cosechada", [(95, 0.30), (117, 1.0)]),
]

q = lambda v: "null" if v is None else (f"'{v}'" if isinstance(v, (str, date)) else repr(round(v, 3)))
rows = {k: [] for k in ["ponds", "cycles", "feedings", "water", "samplings", "harvests", "expenses"]}
resumen = []

for i, (nombre, ha, siembra, etapa, cosechas) in enumerate(PISCINAS, 1):
    larvas = int(DENSIDAD_M2 * ha * 10_000)
    cerrada = any(f >= 1.0 for _, f in cosechas)
    fin_dia = max(d for d, f in cosechas if f >= 1.0) if cerrada else (HOY - siembra).days
    pond, cyc = uid("pond", i), uid("cycle", i)
    estado = "seca" if cerrada else "activa"
    rows["ponds"].append((pond, nombre, ha, estado))
    costo_larva = round(larvas / 1000 * PRECIO_LARVA_MILLAR, 2)
    cierre = siembra + timedelta(days=fin_dia) if cerrada else None
    rows["cycles"].append((cyc, pond, siembra, larvas, PESO_SIEMBRA_G, costo_larva, "Laboratorio (simulado)", cierre))

    # ruido propio de cada piscina (crecimiento ±4 %, supervivencia ±3 pts)
    fg = random.uniform(0.96, 1.04)
    fs = random.uniform(-0.03, 0.03)
    retirada = 0.0  # fracción de la población cosechada en raleos
    feed_kg = feed_usd = 0.0
    tot = {"energia": 0.0, "combustible": 0.0, "mano_obra": 0.0, "insumos": 0.0, "otros": 0.0}
    ingresos = lb_cos = 0.0

    def poblacion(d):
        return larvas * max(0.0, min(1.0, supervivencia(d) + fs * min(1, d / 60))) * (1 - retirada)

    # preparación (antes de la siembra)
    prep = round(PREP_HA * ha, 2)
    rows["expenses"].append((uid("exp", i, "prep"), cyc, siembra - timedelta(days=3), "otros", prep, "Preparación de piscina: secado, encalado, filtros"))
    tot["otros"] += prep

    for d in range(1, fin_dia + 1):
        dia = siembra + timedelta(days=d)
        if dia > HOY:
            break
        w = peso(d) * fg
        # cosechas del día (raleo o final)
        for cd, frac in cosechas:
            if cd == d:
                pob = poblacion(d)
                sacados = pob if frac >= 1.0 else larvas * supervivencia(d) * frac
                lb = sacados * w / LB
                p = precio_lb(w)
                rows["harvests"].append((uid("harv", i, d), cyc, dia, round(lb, 2), round(w, 2), p, COMPRADOR))
                ingresos += lb * p; lb_cos += lb
                if frac < 1.0:
                    retirada += frac
        if cerrada and d == fin_dia:
            break
        # alimento diario
        biomasa_kg = poblacion(d) * w / 1000
        kg = biomasa_kg * tasa_alimento(w) * 0.95 * random.uniform(0.9, 1.1)
        marca, precio = BAL_INICIAL if d <= 30 else BAL_ENGORDE
        kg = round(kg, 1)
        if kg > 0:
            rows["feedings"].append((uid("feed", i, d), cyc, dia, kg, marca, round(kg * precio, 2)))
            feed_kg += kg; feed_usd += round(kg * precio, 2)
        # calidad de agua, cada 2 días a las 05:30 (hora de oxígeno mínimo)
        if d % 2 == 0:
            od = round(random.gauss(4.3 - min(w, 25) * 0.04, 0.5), 2)
            if random.random() < 0.04:
                od = round(random.uniform(2.2, 2.9), 2)  # evento de oxígeno bajo
            rows["water"].append((uid("water", i, d), cyc, f"{dia} 05:30:00-05", od, round(random.gauss(7.9, 0.15), 2),
                                  round(random.gauss(27.0, 0.8), 1), round(random.gauss(22, 2), 1), round(random.uniform(5, 15), 1)))
        # muestreo semanal
        if d % 7 == 0:
            pob = poblacion(d)
            muertos = int(larvas * (supervivencia(d - 7) - supervivencia(d)) * (1 - retirada))
            rows["samplings"].append((uid("samp", i, d), cyc, dia, round(w * random.uniform(0.98, 1.02), 2),
                                      int(round(pob, -3)), max(0, muertos // 100), None))
        # gastos semanales (los domingos de cultivo) y al cierre
        if d % 7 == 0 or (cerrada and d == fin_dia - 1) or (not cerrada and dia == HOY):
            dias = 7 if d % 7 == 0 else d % 7
            for cat, monto, nota in [
                ("mano_obra", MANO_OBRA_HA_DIA * ha * dias, "Personal de campo y vigilancia"),
                ("combustible", COMBUSTIBLE_HA_DIA * ha * dias, "Diésel para bombeo"),
                ("insumos", INSUMOS_HA_DIA * ha * dias, "Probióticos, cal, fertilizante"),
                ("energia", ENERGIA_KWH_HA_DIA * ha * dias * TARIFA_KWH if d >= 40 else 0, "Aireación nocturna (kWh × tarifa AV)"),
            ]:
                if monto > 0:
                    m = round(monto * random.uniform(0.92, 1.08), 2)
                    rows["expenses"].append((uid("exp", i, d, cat), cyc, dia, cat, m, nota))
                    tot[cat] += m

    resumen.append(dict(piscina=nombre, etapa=etapa, hectareas=ha, siembra=siembra, dias=min(fin_dia, (HOY - siembra).days),
                        larvas=larvas, alimento_kg=round(feed_kg), costo_larva=costo_larva, costo_alimento=round(feed_usd, 2),
                        **{f"gasto_{k}": round(v, 2) for k, v in tot.items()},
                        libras_cosechadas=round(lb_cos), ingresos=round(ingresos, 2)))

# ---------------------------------------------------------------- SQL ----------
sql = [f"""-- Simulación Acuimachala: "Camaronera Demo", 5 piscinas en distintas etapas (corte {HOY}).
-- Generado por supabase/seed/generar_simulacion.py. No editar a mano: cambie los supuestos y regenere.
-- Supuestos y fuentes: docs/simulacion-sector-camaronero.md
--
-- Cómo cargarlo: Supabase > SQL Editor > pegar y ejecutar. Cambie el correo de abajo por el de su
-- usuario para quedar como admin de la empresa demo. Volver a ejecutarlo borra y recrea la demo.

begin;
create temp table _cfg as select 'SU_CORREO@ejemplo.com'::text as email;  -- <- su correo de login

delete from public.companies where id = '{uid('company')}';
insert into public.companies (id, name, plan, pond_limit) values ('{uid('company')}', 'Camaronera Demo (simulación)', 'basico', 10);
insert into public.memberships (company_id, user_id, role)
  select '{uid('company')}', u.id, 'admin' from auth.users u join _cfg on lower(u.email) = lower(_cfg.email);
-- Si el correo no coincide y el proyecto tiene un solo usuario, se usa ese.
insert into public.memberships (company_id, user_id, role)
  select '{uid('company')}', u.id, 'admin' from auth.users u
  where not exists (select 1 from public.memberships where company_id = '{uid('company')}')
    and (select count(*) from auth.users) = 1;

"""]
co = f"'{uid('company')}'"
def ins2(tabla, cols, data):
    if not data:
        return ""
    vals = ",\n".join("  (" + ", ".join(q(v) for v in r) + f", {co})" for r in data)
    return f"insert into public.{tabla} ({', '.join(cols)}, company_id) values\n{vals};\n\n"

sql.append(ins2("ponds", ["id", "name", "hectares", "status"], rows["ponds"]))
sql.append(ins2("cycles", ["id", "pond_id", "stocking_date", "larvae_stocked", "stocking_weight_g", "larvae_cost", "hatchery", "closed_at"], rows["cycles"]))
sql.append(ins2("feedings", ["id", "cycle_id", "date", "kg", "brand", "cost"], rows["feedings"]))
sql.append(ins2("water_readings", ["id", "cycle_id", "taken_at", "oxygen_mg_l", "ph", "temp_c", "salinity_ppt", "water_exchange_pct"], rows["water"]))
sql.append(ins2("samplings", ["id", "cycle_id", "date", "avg_weight_g", "estimated_population", "mortality_count", "notes"], rows["samplings"]))
sql.append(ins2("harvests", ["id", "cycle_id", "date", "pounds", "avg_weight_g", "price_per_lb", "buyer"], rows["harvests"]))
sql.append(ins2("expenses", ["id", "cycle_id", "date", "category", "amount", "note"], rows["expenses"]))
sql.append("""drop table _cfg;
commit;

-- Si no apareció la empresa en la app, revise que el correo de arriba sea el de su usuario:
--   select email from auth.users;
""")
(OUT / "simulacion_5_piscinas.sql").write_text("".join(sql))

with open(OUT / "simulacion_resumen.csv", "w", newline="") as f:
    w = csv.DictWriter(f, fieldnames=list(resumen[0]))
    w.writeheader(); w.writerows(resumen)
print({k: len(v) for k, v in rows.items()})
