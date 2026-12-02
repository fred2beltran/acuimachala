# Acuimachala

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
  piscinas y que se respeta el límite de piscinas de cada camaronera. Necesita Postgres instalado.

## Datos de simulación (demo)

`supabase/seed/simulacion_5_piscinas.sql` crea la empresa **Camaronera Demo (simulación)** con 5 piscinas
en distintas etapas (recién sembrada, engorde temprano, engorde medio, precosecha con raleo y cosechada),
con alimentación diaria, calidad de agua, muestreos semanales, cosechas y gastos. Los parámetros salen de
un análisis del sector camaronero ecuatoriano: ver [docs/simulacion-sector-camaronero.md](docs/simulacion-sector-camaronero.md).

- Cargar: en Supabase *SQL Editor*, cambie el correo de la línea `_cfg` por el suyo y ejecute el archivo.
  Volver a ejecutarlo borra y recrea solo la empresa demo.
- Regenerar con otros supuestos: edite `supabase/seed/generar_simulacion.py` y corra `npm run seed:generar`.
- `npm run test:seed`: comprueba en un Postgres local que la simulación carga sobre las migraciones.

## Roles

- **admin**: todo (piscinas, siembras, cosechas, gastos, cierre de ciclo).
- **campo**: registra alimentación, calidad de agua y muestreos.

## Registro sin señal (pantalla Campo)

- Abrir Acuimachala una vez con señal y entrar a **Campo**: el teléfono guarda esa pantalla (service worker `public/sw.js`) y la lista de piscinas con ciclo abierto.
- Sin señal, la app abre en Campo. Alimentación, calidad de agua y muestreos quedan en el teléfono (`lib/offline-queue.ts`) y se envían solos cuando vuelve la conexión, o con "Enviar ahora".
- Cada registro lleva su propio id: si un envío se corta a medias y se repite, no se duplica.
- Si la base rechaza un registro (por ejemplo, el ciclo se cerró), queda en la lista con el motivo para revisarlo o borrarlo.
- No requiere migración nueva. Se puede instalar como app desde el navegador del celular ("Agregar a pantalla de inicio").

## Pendiente para próximas iteraciones

- ~~Invitar usuarios desde la app~~ (hecho: pantalla Equipo, migración 0003).
- ~~Guardado sin conexión en el celular~~ (hecho: pantalla Campo).
- Sin cobro ni planes en la interfaz: el sistema es de uso interno e integrable (ERP). Las tablas de la migración 0004 siguen en la base, sin pantallas; la 0006 sube el límite a 1000 piscinas y quita los vencimientos.
- ~~Exportar a Excel/PDF~~ (hecho: Excel por ciclo y de todos los ciclos; reporte imprimible para guardar como PDF). (Gráficos de tendencia y rangos de alerta por empresa: hechos, migración 0005.)

