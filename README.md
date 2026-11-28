# Sistema Camaronero (nombre provisional)

Software web por suscripción para camaroneras: piscinas, siembras, registro diario
(alimento, calidad de agua, muestreos), cosechas, gastos e indicadores
(FCR, supervivencia, biomasa, costo por libra, costo por ha·día).
Multiempresa: cada camaronera cliente solo ve sus propios datos.

Pila: Next.js 15 (App Router) + Supabase (Postgres, Auth, seguridad por fila).

## Puesta en marcha

1. Crea un proyecto en [Supabase](https://supabase.com).
2. En *SQL Editor*, ejecuta `supabase/migrations/0001_nucleo.sql`.
3. Copia `.env.example` a `.env.local` y pon la URL y la anon key del proyecto.
4. `npm install` y `npm run dev`. Abre http://localhost:3000, crea una cuenta y registra tu camaronera.

## Pruebas

- `npm test`: cálculo de indicadores.
- `npm run test:db`: crea un Postgres local temporal, aplica la migración y comprueba
  que una empresa no ve ni escribe datos de otra, que el personal de campo no crea
  piscinas y que el plan gratis se limita a 3 piscinas. Necesita Postgres instalado.

## Roles

- **admin**: todo (piscinas, siembras, cosechas, gastos, cierre de ciclo).
- **campo**: registra alimentación, calidad de agua y muestreos.

## Pendiente para próximas iteraciones

- Invitar usuarios desde la app (hoy se agregan en la tabla `memberships`).
- Guardado sin conexión en el celular y sincronización.
- Cobro de suscripciones (Paddle/Lemon Squeezy o Kushki/Payphone) y panel del dueño del SaaS.
- Gráficos de tendencia, rangos de alerta configurables por empresa, exportar a Excel/PDF.
- Marca definitiva (`lib/brand.ts`, `public/manifest.webmanifest`).
