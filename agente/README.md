# Agente de conexiones de Acuimachala

La app publicada (Vercel) está en internet y no puede llegar a una IP de tu red interna como `10.100.46.32`. Este agente corre **dentro de tu red**, junto al PostgreSQL del ERP, y se publica por tu **túnel de Cloudflare**. La app le habla por HTTPS y el agente abre la conexión adentro.

```
Acuimachala (Vercel) ──HTTPS──► Cloudflare ──túnel──► cloudflared ──► agente :8787 ──► PostgreSQL 10.100.46.32:54320
```

**Seguridad**
- Cada pedido lleva una clave secreta (`CLAVE_AGENTE`). Sin ella, el agente responde 401.
- El agente solo conecta a los servidores de `PERMITIR`; el resto de tu red no queda expuesto.
- Escucha solo en `127.0.0.1`: el único que le llega es cloudflared en el mismo equipo. No abres puertos en el router.
- Recomendado: poner Cloudflare Access delante con un *service token* (paso 4), así nadie llega ni siquiera a pedir la clave.
- El agente no guarda ni registra contraseñas.

**Qué puede pedir la app**
- `POST /v1/probar`: abre la conexión y lee la versión del servidor.
- `POST /v1/usuario` (versión 1.4): nombre, apellido y usuario del ERP de una cédula, para «Crear cuenta». Consulta fija y de solo lectura sobre `comercial.usuario` (`USUARIO_SQL`, desde 1.4.1); la app solo manda la cédula de 10 dígitos.
- `POST /v1/centros-costo` (versión 1.5): crea en `saeccosn` los centros de costo de la estructura de la app (camaroneras, piscinas, pre-criaderos, corridas y etapas). Solo `INSERT` de los códigos que faltan, con consultas fijas (`centros-costo.mjs`), en una transacción; nunca `UPDATE` ni `DELETE`. En modo `vista_previa` corre `READ ONLY` y no escribe nada. Conviene que el usuario del ERP de la conexión tenga solo `SELECT` e `INSERT` sobre `saeccosn` para esto.
- `POST /v1/movimiento-inventario` (versión 1.6): graba un descargo de bodega como egreso del ERP (transacción configurable, C001): cabecera en `saeminv` y una línea por producto en `saedmov`, con estado 1 (pendiente de contabilizar en el ERP). Consultas fijas (`movimientos-inventario.mjs`) en una sola transacción: lee usuario (`comercial.usuario`), ejercicio (`saeejer`), stock, costo y unidad (`saeprbo`) y verifica que los centros de costo existan (`saeccosn`); si falta stock no graba nada. Toma el secuencial de `saedefi` + 1 con bloqueo y, después de usarlo, lo guarda allí. No graba dos veces el mismo descargo (referencia de la app en `minv_cm2_minv`). En `vista_previa` corre `READ ONLY`.
- `POST /v1/anular-movimiento` (versión 1.6): replica en el ERP la anulación hecha en la app. Solo si el egreso sigue en estado 1 (pendiente de contabilizar): cabecera con `minv_est_minv = '0'` y total 0, líneas con `dmov_est_dmov = '0'` y cantidades y costos en 0. Si ya está contabilizado, no lo toca y avisa.
- `POST /v1/costos-movimientos` (versión 1.7): solo lectura (`READ ONLY`). Devuelve el estado y el costo actual de las líneas `saedmov` (`dmov_cun_dmov`, que reescribe el recálculo del ERP en los egresos en estado 1) de los egresos que grabó la app, buscados por comprobante y referencia. Sirve para que la app tome el costo cuando el ERP recalcula el costo promedio (devoluciones, modificaciones, anulaciones). No necesita permisos nuevos: solo `SELECT` en `saeminv` y `saedmov`.
  Permisos que necesita el usuario del ERP: `SELECT` en esas tablas, `INSERT` en `saeminv` y `saedmov`, `UPDATE (defi_trs_defi)` en `saedefi`, `UPDATE (minv_est_minv, minv_tot_minv)` en `saeminv` y `UPDATE (dmov_est_dmov, dmov_can_dmov, dmov_cun_dmov, dmov_cto_dmov, dmov_pun_dmov, dmov_cost_pro)` en `saedmov`.
  Desde 1.8.0 se graba igual que el consumo del ERP: no graba con el ejercicio o el periodo cerrados (`saeejer`, `saeprdo`), descuenta el stock en `saeprbo` (con bloqueo de la fila) y graba el kardex en `saecost` (tipo E); al anular devuelve el stock y pone ese kardex en estado 0. Permisos nuevos:
  ```sql
  GRANT SELECT ON public.saeprdo, public.saetcam, public.saecost TO <usuario_del_agente>;
  GRANT UPDATE (prbo_dis_prod) ON public.saeprbo TO <usuario_del_agente>;
  GRANT INSERT, UPDATE (cost_est_cost) ON public.saecost TO <usuario_del_agente>;
  ```
  Desde 1.9.0 la anulación es igual a la del ERP (`eliminar_movimiento`): no anula si el egreso tiene asiento contable (`minv_comp_cont` distinto de vacío y de 0); copia la cabecera y las líneas a `saeminv_an` y `saedmov_an` (columnas que están en las dos tablas) antes de poner en cero; pone en cero los mismos campos que el ERP en `saeminv` y `saedmov`; y registra la anulación en `saeuminv_an` (estado AN, `usuario_id` de `comercial.usuario` de quien anula en la app, por su cédula, o el usuario web que grabó el egreso; desde 1.9.1). Permisos nuevos:
  ```sql
  GRANT INSERT ON public.saeminv_an, public.saedmov_an, public.saeuminv_an TO <usuario_del_agente>;
  GRANT SELECT ON public.saeuminv_an TO <usuario_del_agente>;  -- para el id uminv_cod_uminv (mayor + 1) si no tiene valor por defecto
  GRANT UPDATE (minv_con_iva, minv_sin_iva, minv_iva_valo, minv_otr_valo, minv_fle_minv, minv_imp_tot, minv_dge_valo) ON public.saeminv TO <usuario_del_agente>;
  GRANT UPDATE (dmov_can_entr, dmov_con_dmov, dmov_pto_dmov, dmov_ds1_dmov, dmov_ds2_dmov, dmov_ds3_dmov, dmov_ds4_dmov, dmov_des_tota,
                dmov_imp_dmov, dmov_iva_dmov, dmov_ice_dmov, dmov_pto1_dmov, dmov_cod_lote) ON public.saedmov TO <usuario_del_agente>;
  ```
- `POST /v1/ingreso-inventario` (versión 1.10): graba la cosecha como ingreso de bodega (transacción 005 «Ingresos de producción», bodega 4 Productos terminados): secuencial de `saedefi` con `defi_tip_defi = '0'`, kardex tipo `I`, suma el stock en `saeprbo` y deja allí el costo promedio nuevo de la bodega. El valor lo pone la app (costo de la corrida que se lleva la cosecha). El producto debe estar creado en esa bodega del ERP. `POST /v1/anular-ingreso` resta el stock (si aún está en la bodega) y pone su kardex en 0. Permiso nuevo:
  ```sql
  GRANT UPDATE (prbo_dis_prod, prbo_uco_prod) ON public.saeprbo TO <usuario_del_agente>;
  ```
- `POST /v1/asiento` (versión 1.11): graba un diario contable de la app como asiento del ERP, igual que la mayorización del ERP: cabecera en `saeasto` (estado MY) y una línea por cuenta y centro de costo en `saedasi` (debe y haber en `dml`/`cml` y en `dme`/`cme`, `dasi_cru_dasi` AC, transacción y documento), en una sola transacción y con las líneas en un solo `INSERT`. Tipo de diario de `saetidu` (egresos 010, ingresos 009, lo demás 051; se cambia en Ajustes), código tipo + mes + 8 dígitos con el secuencial de `saesecu` (se actualiza allí), ejercicio y periodo abiertos, usuario por la cédula. Los egresos e ingresos que contabiliza (C001, 005) quedan con `minv_est_minv = 'M'` y `minv_comp_cont` = código del asiento, como los deja el ERP. Revisa que el diario cuadre y que existan las cuentas (`saecuen`) y los centros de costo (`saeccosn`); si falta algo no graba nada. No graba dos veces el mismo diario (referencia de la app al inicio de `asto_det_asto`). En `vista_previa` corre `READ ONLY`. Permisos nuevos:
  ```sql
  GRANT SELECT ON public.saeasto, public.saetidu, public.saecuen TO <usuario_del_agente>;
  GRANT INSERT ON public.saeasto, public.saedasi TO <usuario_del_agente>;
  GRANT USAGE ON SEQUENCE public.saedasi_dasi_cod_dasi_seq TO <usuario_del_agente>;
  GRANT SELECT, INSERT, UPDATE (secu_asi_comp, secu_dia_comp) ON public.saesecu TO <usuario_del_agente>;
  GRANT UPDATE (minv_est_minv, minv_comp_cont, minv_tran_minv) ON public.saeminv TO <usuario_del_agente>;
  -- El disparador de auditoría (audit.if_modified_func) escribe en el esquema audit: si no es SECURITY DEFINER,
  -- el usuario también necesita INSERT en su tabla (ver grants_1.11.sql).
  ```
- `POST /v1/asientos-estado` (versión 1.12): solo lectura (`READ ONLY`). Devuelve cómo están en el ERP los asientos que grabó la app: tipo de diario y su nombre (`saetidu`), fecha, estado (MY mayorizado, PE pendiente, AN anulado), total, detalle, usuario y hora de grabación, número de líneas y movimientos de inventario que contabiliza (`saeminv.minv_comp_cont`). No necesita permisos nuevos.
- `POST /v1/anular-asiento` (versión 1.13): anula un asiento que grabó la app (detalle que empieza con «ACUIMACHALA »), con ejercicio abierto y periodo sin cerrar: como la ruta B del ERP: copia cabecera y líneas a `saeasto_an` y `saedasi_an` (columnas comunes), pone en cero el detalle (`dasi_dml/cml/dme/cme`), deja `asto_est_asto = 'AN'` con `asto_vat_asto = 0`, `asto_usu_modi` (usuario_id de quien anula) y `asto_fec_modi`, y devuelve a `'1'` (sin asiento) los `saeminv` que ese asiento mayorizó. En vista previa solo revisa. Permisos: `grants_1.13.sql`.
- `POST /v1/inventario` (versión 1.3): productos de una bodega con código de barras, unidad, stock disponible y costo promedio, para el descargo de alimento. Es la **consulta de la empresa, fija y de solo lectura** (`INVENTARIO_SQL` en `agente.mjs`, transacción `READ ONLY`) sobre `saeprbo`, `saeprod`, `saeunid`, `saelinp`, `saegrpr`, `saecate` y `saemarc`. La app solo manda empresa, sucursal, bodega y, si hace falta, códigos de producto; nunca SQL. Para actualizar un agente instalado: `actualizar.ps1` en PowerShell como administrador.

Para actualizar: copia `agente.mjs`, `asientos.mjs`, `centros-costo.mjs`, `movimientos-inventario.mjs` y `package.json` encima de los anteriores y reinicia el servicio (tarea programada: `Stop-ScheduledTask AcuimachalaAgente; Start-ScheduledTask AcuimachalaAgente`; con NSSM: `nssm restart AcuimachalaAgente`; con Docker, vuelve a construir la imagen).

Necesitas un equipo de la red que esté siempre encendido y que llegue al PostgreSQL (puede ser el mismo donde ya corre cloudflared).

## 1. Configurar

1. Copia la carpeta `agente/` a ese equipo, por ejemplo en `C:\acuimachala-agente`.
2. Copia `.env.example` como `.env` y completa:
   - `CLAVE_AGENTE`: genérala con
     ```powershell
     node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
     ```
   - `PERMITIR=10.100.46.32:54320` (agrega otros `host:puerto` separados por coma si hace falta).

## 2a. Instalar como servicio de Windows

Requiere Node.js 20 o superior (`winget install OpenJS.NodeJS.LTS`).

```powershell
cd C:\acuimachala-agente
npm install --omit=dev
node agente.mjs
```

Si dice `Agente Acuimachala 1.4.1 escuchando en http://127.0.0.1:8787`, ciérralo (Ctrl+C) y regístralo como servicio con NSSM para que arranque con Windows:

```powershell
winget install NSSM.NSSM
nssm install AcuimachalaAgente "C:\Program Files\nodejs\node.exe" "C:\acuimachala-agente\agente.mjs"
nssm set AcuimachalaAgente AppDirectory C:\acuimachala-agente
nssm set AcuimachalaAgente Start SERVICE_AUTO_START
nssm start AcuimachalaAgente
```

## 2b. O con Docker

```powershell
cd C:\acuimachala-agente
docker build -t acuimachala-agente .
docker run -d --name acuimachala-agente --restart unless-stopped --env-file .env -e ESCUCHAR=0.0.0.0 -p 127.0.0.1:8787:8787 acuimachala-agente
```

## 3. Publicarlo por el túnel de Cloudflare

**Túnel administrado desde el panel** (Zero Trust → Networks → Tunnels → tu túnel → *Public Hostname* → *Add*):
- Subdominio: `agente` · Dominio: el tuyo
- Tipo: `HTTP` · URL: `localhost:8787`

**Túnel con archivo `config.yml`:** agrega la regla de `cloudflared-ejemplo.yml` antes de la regla final `http_status:404` y reinicia cloudflared.

Comprueba desde cualquier navegador: `https://agente.tudominio.com/salud` debe responder `{"ok":true,"agente":"acuimachala",...}`.

## 4. (Recomendado) Cloudflare Access con service token

1. Zero Trust → Access → Service Auth → *Create Service Token*. Copia el **Client ID** y el **Client Secret** (el secreto se muestra una sola vez).
2. Zero Trust → Access → Applications → *Add* → Self-hosted, dominio `agente.tudominio.com`.
3. Política con acción **Service Auth** que incluya ese service token.

Con esto, Cloudflare rechaza cualquier pedido que no traiga el token antes de que llegue a tu red. (La comprobación de `/salud` desde el navegador dejará de funcionar; es lo esperado.)

## 5. Registrar la conexión en Acuimachala

Ajustes → Conexiones → Nueva conexión:
- **Tipo:** Por agente (túnel)
- **URL del agente:** `https://agente.tudominio.com`
- **Clave del agente:** la `CLAVE_AGENTE` del paso 1
- **Cloudflare Access:** Client ID y Client Secret del paso 4 (si lo hiciste)
- Servidor `10.100.46.32`, puerto `54320`, base, usuario y contraseña del PostgreSQL

Pulsa **Probar conexión**. El servidor y el puerto deben estar en `PERMITIR`.

## Problemas comunes

| Mensaje en la app | Qué revisar |
|---|---|
| Clave del agente incorrecta | Que la clave en Ajustes sea igual a `CLAVE_AGENTE` |
| Cloudflare Access bloqueó el pedido | Client ID / Secret del service token y la política Service Auth |
| El túnel no responde | Que cloudflared y el servicio del agente estén corriendo |
| El agente no tiene permitido conectar a … | Agregar `host:puerto` a `PERMITIR` y reiniciar el servicio |
| No hubo respuesta del servidor | Que el equipo del agente llegue al PostgreSQL (cortafuegos, `pg_hba.conf`) |
