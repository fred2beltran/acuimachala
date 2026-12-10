import type { Metadata } from "next";
import { Flash } from "@/components/Flash";
import { SubmitButton } from "@/components/SubmitButton";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireCompany } from "@/lib/data";
import { rangesOf } from "@/lib/series";
import { GrowthChart } from "@/components/GrowthChart";
import { parseReferenceTable, referenceTableText, type GrowthPoint } from "@/lib/crecimiento";
import Link from "next/link";
import { Drawer } from "@/components/Drawer";
import { fmtDateTime } from "@/lib/format";
import { isPrivateHost } from "@/lib/conexiones";
import { ConnectionForm, type ConnectionView } from "./ConnectionForm";
import { deleteConnection, testSavedConnection } from "./conexiones-actions";
import { DescargoBodegaAjustes } from "./DescargoBodegaAjustes";
import { EstructuraErp } from "./EstructuraErp";
import { APP_COMMIT, APP_VERSION, migrationFiles, pendingMigrations } from "@/lib/version";
import { DEFAULT_HARVEST_TARGET_G, HARVEST_TARGET_MAX_G, HARVEST_TARGET_MIN_G, harvestTarget } from "@/lib/proyeccion";

const PLACEHOLDER = ["15 1,0", "30 3,2", "45 6,5", "60 10,1", "75 13,8", "90 17,5"].join(String.fromCharCode(10));

export const metadata: Metadata = { title: "Ajustes" };

/** Distingue "falta la tabla" de "falta el permiso", para indicar la migración correcta. */
function setupHint(error: { code?: string; message?: string }, migration: string) {
  if (error.code === "42501")
    return <>Falta dar permiso a la tabla: ejecuta la migración <b>0017_permisos_curva_conexiones.sql</b> en Supabase.</>;
  if (error.code === "42P01" || error.code === "PGRST205")
    return <>Hay que ejecutar la migración <b>{migration}</b> en Supabase.</>;
  return <>No se pudo leer: {error.message}</>;
}

async function save(f: FormData) {
  "use server";
  const { supabase, membership } = await requireCompany();
  const n = (k: string) => Number(String(f.get(k) ?? "").replace(",", "."));
  const { error } = await supabase
    .from("companies")
    .update({
      name: String(f.get("name") ?? "").trim(),
      oxygen_min: n("oxygen_min"),
      ph_min: n("ph_min"),
      ph_max: n("ph_max"),
      temp_min: n("temp_min"),
      temp_max: n("temp_max"),
    })
    .eq("id", membership.company_id);
  if (error) {
    const msg = error.code === "23514" ? "Revisa los rangos: el mínimo debe ser menor que el máximo" : error.message;
    redirect("/ajustes?error=" + encodeURIComponent(msg));
  }
  revalidatePath("/", "layout");
  redirect("/ajustes?ok=1");
}

/** Modo explicativo: muestra u oculta las ayudas (botón «+», pasos del ciclo) para todos los usuarios. */
async function saveExplain(f: FormData) {
  "use server";
  const { supabase, membership } = await requireCompany();
  if (membership.role !== "admin") redirect("/");
  const on = f.get("explain_mode") === "on";
  const { error } = await supabase.from("companies").update({ explain_mode: on }).eq("id", membership.company_id);
  if (error) {
    const msg = error.code === "42703" || error.code === "PGRST204" || error.code === "42501" ? "Falta ejecutar la migración 0026_modo_explicativo.sql en Supabase (completa, con el permiso del final)" : error.message;
    redirect("/ajustes?error=" + encodeURIComponent(msg) + "#ayudas");
  }
  revalidatePath("/", "layout");
  redirect(`/ajustes?ok=${encodeURIComponent(on ? "Modo explicativo activado" : "Modo explicativo desactivado")}#ayudas`);
}

/** Registro de agua: muestra u oculta la sección Laboratorio (amonio, nitrito, alcalinidad). Oculta por defecto. */
async function saveWaterLab(f: FormData) {
  "use server";
  const { supabase, membership } = await requireCompany();
  if (membership.role !== "admin") redirect("/");
  const on = f.get("water_lab") === "on";
  const { error } = await supabase.from("companies").update({ water_lab: on }).eq("id", membership.company_id);
  if (error) {
    const msg = error.code === "42703" || error.code === "PGRST204" || error.code === "42501" ? "Falta ejecutar la migración 0031_laboratorio_agua.sql en Supabase (completa, con el permiso del final)" : error.message;
    redirect("/ajustes?error=" + encodeURIComponent(msg) + "#laboratorio");
  }
  revalidatePath("/", "layout");
  redirect(`/ajustes?ok=${encodeURIComponent(on ? "Sección Laboratorio visible en el registro de agua" : "Sección Laboratorio oculta en el registro de agua")}#laboratorio`);
}

/** Peso objetivo de cosecha (g): con él, el Inicio estima la fecha de cosecha de cada piscina. */
async function saveHarvestTarget(f: FormData) {
  "use server";
  const { supabase, membership } = await requireCompany();
  if (membership.role !== "admin") redirect("/");
  const g = Number(String(f.get("harvest_target_g") ?? "").trim().replace(",", "."));
  if (!Number.isFinite(g) || g < HARVEST_TARGET_MIN_G || g > HARVEST_TARGET_MAX_G)
    redirect("/ajustes?error=" + encodeURIComponent(`El peso objetivo debe estar entre ${HARVEST_TARGET_MIN_G} y ${HARVEST_TARGET_MAX_G} g`) + "#objetivo");
  const { error } = await supabase.from("companies").update({ harvest_target_g: Math.round(g * 100) / 100 }).eq("id", membership.company_id);
  if (error) {
    const msg = error.code === "42703" || error.code === "PGRST204" || error.code === "42501" ? "Falta ejecutar la migración 0045_peso_objetivo_cosecha.sql en Supabase (completa, con el permiso del final)" : error.message;
    redirect("/ajustes?error=" + encodeURIComponent(msg) + "#objetivo");
  }
  revalidatePath("/");
  redirect(`/ajustes?ok=${encodeURIComponent(`Peso objetivo de cosecha: ${String(Math.round(g * 100) / 100).replace(".", ",")} g`)}#objetivo`);
}

/** Guarda la curva de referencia propia (reemplaza la anterior). Vacía, vuelve a la mejor corrida. */
async function saveReference(f: FormData) {
  "use server";
  const { supabase, membership } = await requireCompany();
  if (membership.role !== "admin") redirect("/");
  const cid = membership.company_id;
  const { points, errors } = parseReferenceTable(String(f.get("curva") ?? ""));
  if (errors.length) redirect("/ajustes?error=" + encodeURIComponent(`Curva de referencia: ${errors.slice(0, 3).join(". ")}`) + "#curva");
  const del = await supabase.from("growth_reference").delete().eq("company_id", cid);
  if (del.error) redirect("/ajustes?error=" + encodeURIComponent("No se pudo guardar la curva. ¿Se ejecutó la migración 0014?") + "#curva");
  if (points.length) {
    const ins = await supabase.from("growth_reference").insert(points.map((p) => ({ company_id: cid, day: p.d, weight_g: p.w })));
    if (ins.error) redirect("/ajustes?error=" + encodeURIComponent(ins.error.message) + "#curva");
  }
  revalidatePath("/");
  redirect(`/ajustes?ok=${points.length ? "curva" : "curva-borrada"}#curva`);
}

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ error?: string; ok?: string; conexion?: string }> }) {
  const { error, ok, conexion } = await searchParams;
  const { supabase, membership } = await requireCompany();
  if (membership.role !== "admin") redirect("/");
  const c = membership.companies;
  // Sin la migración 0014 no hay tabla: se avisa en el panel.
  const refRes = await supabase.from("growth_reference").select("day, weight_g").eq("company_id", membership.company_id).order("day");
  const refPoints: GrowthPoint[] = (refRes.data ?? []).map((x: any) => ({ d: Number(x.day), w: Number(x.weight_g) }));
  // Conexiones: la contraseña cifrada no se lee; de la clave del agente y del secreto de
  // Cloudflare solo se pasa al formulario si existen (sí/no), nunca su valor.
  const BASE_COLS = "id, name, host, port, database_name, username, ssl_mode, last_test_at, last_test_ok, last_test_message";
  const connQuery = (cols: string) => supabase.from("db_connections").select(cols).eq("company_id", membership.company_id).order("name");
  let connRes = await connQuery(BASE_COLS + ", mode, agent_url, agent_key_enc, cf_access_client_id, cf_access_secret_enc");
  const agentCols = connRes.error?.code !== "42703";
  if (!agentCols) connRes = await connQuery(BASE_COLS);
  type ConnRow = ConnectionView & { last_test_at: string | null; last_test_ok: boolean | null; last_test_message: string | null };
  const conns: ConnRow[] = ((connRes.data ?? []) as any[]).map(({ agent_key_enc, cf_access_secret_enc, ...x }) => ({
    ...x, mode: x.mode ?? "directa", has_agent_key: !!agent_key_enc, has_cf_secret: !!cf_access_secret_enc,
  }));
  const hasCipherKey = (process.env.CONEXIONES_CLAVE ?? "").trim().length >= 32;
  const editing = conexion === "nueva" ? null : conns.find((x) => x.id === conexion);
  const okMsg = ok === "curva" ? "Curva de referencia guardada" : ok === "curva-borrada" ? "Curva borrada: el tablero vuelve a usar la mejor corrida anterior" : ok === "1" ? "Cambios guardados" : ok;
  const r = rangesOf(c);
  // Migraciones del repositorio frente a las registradas en Supabase (migración 0027).
  const migRes = await supabase.from("schema_migrations").select("version");
  const files = migrationFiles();
  const pending = migRes.error ? [] : pendingMigrations(files, (migRes.data ?? []).map((x: { version: string }) => x.version));
  const explainRes = await supabase.from("companies").select("explain_mode").eq("id", membership.company_id).maybeSingle();
  const explainMissing = !!explainRes.error;
  const explain = (explainRes.data as { explain_mode?: boolean } | null)?.explain_mode !== false;
  // Estructura de centros de costo (0009 y 0033): raíz 1 de la empresa, camaroneras y lo que no sigue la regla.
  const [rootRes, farmsRes, issuesRes] = await Promise.all([
    supabase.from("cost_centers").select("path, name").eq("company_id", membership.company_id).is("parent_id", null).maybeSingle(),
    supabase.from("farms").select("code, name").eq("company_id", membership.company_id).order("code"),
    supabase.rpc("cost_coding_issues", { cid: membership.company_id }),
  ]);
  const root = rootRes.data as { path: string; name: string } | null;
  const farmCodes = ((farmsRes.data ?? []) as { code: string; name: string }[]).filter((f) => f.code !== "00");
  const codingIssues = issuesRes.error ? null : ((issuesRes.data ?? []) as { kind: string; detail: string }[]);
  const labRes = await supabase.from("companies").select("water_lab").eq("id", membership.company_id).maybeSingle();
  const labMissing = !!labRes.error;
  const waterLab = !labMissing && (labRes.data as { water_lab?: boolean } | null)?.water_lab === true;
  const targetRes = await supabase.from("companies").select("harvest_target_g").eq("id", membership.company_id).maybeSingle();
  const targetMissing = !!targetRes.error;
  const targetG = harvestTarget((targetRes.data as { harvest_target_g?: unknown } | null)?.harvest_target_g);
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Ajustes</h1>
          <p className="page-sub">Datos de la camaronera y rangos que disparan las alertas</p>
        </div>
      </header>
      <Flash ok={okMsg} error={error} />
      <section className="panel" aria-labelledby="version-t" id="version">
        <header className="panel-head">
          <h2 id="version-t">Versión y base de datos</h2>
          <span className="panel-meta">v{APP_VERSION}{APP_COMMIT && ` · ${APP_COMMIT}`}</span>
        </header>
        {migRes.error ? (
          <p className="panel-note">Para saber qué migraciones faltan, ejecuta en Supabase la migración <b>0027_registro_migraciones.sql</b>.</p>
        ) : pending.length === 0 ? (
          <p className="panel-note">La base de datos está al día: las {files.length} migraciones de esta versión están aplicadas.</p>
        ) : (
          <div className="panel-body">
            <p className="alert">Faltan {pending.length === 1 ? "1 migración" : `${pending.length} migraciones`} en Supabase. Ejecútalas en orden en el editor SQL; cada una se registra sola al terminar.</p>
            <ul>{pending.map((m) => <li key={m.version}><code>{m.version}_{m.name}.sql</code></li>)}</ul>
          </div>
        )}
      </section>
      <section className="panel" aria-labelledby="estructura-t" id="estructura">
        <header className="panel-head">
          <h2 id="estructura-t">Estructura de centros de costo</h2>
          {codingIssues && <span className={`status ${codingIssues.length ? "amarillo" : "verde"}`}>{codingIssues.length ? `${codingIssues.length} por revisar` : "Al día"}</span>}
        </header>
        <div className="panel-body">
          <p>Empresa: <b>{root?.path ?? "1"}</b> {root?.name ?? c.name}{root && root.name !== c.name ? ` (${c.name})` : ""}</p>
          <p>Camaroneras: {farmCodes.length ? farmCodes.map((f) => `${root?.path ?? "1"}.${f.code} ${f.name}`).join(" · ") : "ninguna todavía"}</p>
          <p className="muted small-note">
            Cada empresa tiene su propio árbol, que empieza en 1. Los códigos se crean solos: camaronera 1.80 (2 dígitos que escribes al crearla),
            piscina 1.80.002 (3 dígitos), corrida 1.80.002.2612 (año y mes de la fecha de inicio) y sus etapas .10 Preparación, .20 Siembra,
            .30 Engorde, .40 Cosecha, .50 Cierre de corrida y .90 Ajustes autorizados.
          </p>
          {codingIssues === null && <p className="panel-note">Para ver si todo sigue la regla, ejecuta en Supabase la migración <b>0033_codificacion_centros_costo.sql</b>.</p>}
          {codingIssues && codingIssues.length > 0 && <ul>{codingIssues.map((x, i) => <li key={i}>{x.detail}</li>)}</ul>}
        </div>
      </section>

      <EstructuraErp db={supabase} cid={membership.company_id} />

      <form action={saveExplain} className="settings">
        <section className="panel" aria-labelledby="ayudas-t" id="ayudas">
          <header className="panel-head">
            <h2 id="ayudas-t">Modo explicativo</h2>
            <span className={`status ${explain ? "verde" : "neutral"}`}>{explain ? "Activado" : "Desactivado"}</span>
          </header>
          <p className="panel-note">Muestra las ayudas para quien está aprendiendo: el botón <b>+</b> que explica cada indicador y cómo se calcula, los pasos del ciclo de la piscina y qué se anota en cada registro. Desactívalo cuando el equipo ya conozca la app. Vale para todos los usuarios de la camaronera.</p>
          {explainMissing && <p className="panel-note">Para guardar este ajuste hay que ejecutar la migración <b>0026_modo_explicativo.sql</b> en Supabase. Mientras tanto, las ayudas se ven siempre.</p>}
          <div className="panel-body">
            <label className="check-row"><input type="checkbox" name="explain_mode" defaultChecked={explain} /><span>Mostrar las ayudas</span></label>
          </div>
          <div className="panel-actions"><SubmitButton>Guardar</SubmitButton></div>
        </section>
      </form>

      <form action={saveWaterLab} className="settings">
        <section className="panel" aria-labelledby="laboratorio-t" id="laboratorio">
          <header className="panel-head">
            <h2 id="laboratorio-t">Registro de agua</h2>
            <span className={`status ${waterLab ? "verde" : "neutral"}`}>{waterLab ? "Laboratorio visible" : "Laboratorio oculto"}</span>
          </header>
          <p className="panel-note">La sección <b>Laboratorio (opcional)</b> pide amonio total, nitrito y alcalinidad. Déjala oculta mientras no se hagan esos análisis; los datos ya anotados se conservan y siguen en el historial. Vale para todos los usuarios de la camaronera.</p>
          {labMissing && <p className="panel-note">Para guardar este ajuste hay que ejecutar la migración <b>0031_laboratorio_agua.sql</b> en Supabase. Mientras tanto, la sección queda oculta.</p>}
          <div className="panel-body">
            <label className="check-row"><input type="checkbox" name="water_lab" defaultChecked={waterLab} /><span>Mostrar la sección Laboratorio en el registro de agua</span></label>
          </div>
          <div className="panel-actions"><SubmitButton>Guardar</SubmitButton></div>
        </section>
      </form>

      <form action={save} className="settings">
        <section className="panel" aria-labelledby="empresa">
          <header className="panel-head"><h2 id="empresa">Camaronera</h2></header>
          <div className="panel-body">
            <label className="field-narrow">Nombre<input name="name" defaultValue={c.name} required /></label>
          </div>
        </section>

        <section className="panel" aria-labelledby="rangos">
          <header className="panel-head"><h2 id="rangos">Rangos de alerta del agua</h2></header>
          <p className="panel-note">Una lectura fuera de estos rangos marca la piscina como <b>Atender ya</b> en el Inicio y en su ciclo. Ajústalos con tu biólogo.</p>
          <div className="panel-body range-list">
            <div className="range-row"><fieldset className="range">
              <legend>Oxígeno disuelto <span className="unit">mg/L</span></legend>
              <label>Mínimo<input name="oxygen_min" type="number" inputMode="decimal" step="0.1" min="0" defaultValue={r.oxygenMin} required /></label>
            </fieldset></div>
            <div className="range-row"><fieldset className="range">
              <legend>pH</legend>
              <label>Mínimo<input name="ph_min" type="number" inputMode="decimal" step="0.1" min="0" max="14" defaultValue={r.phMin} required /></label>
              <label>Máximo<input name="ph_max" type="number" inputMode="decimal" step="0.1" min="0" max="14" defaultValue={r.phMax} required /></label>
            </fieldset></div>
            <div className="range-row"><fieldset className="range">
              <legend>Temperatura <span className="unit">°C</span></legend>
              <label>Mínima<input name="temp_min" type="number" inputMode="decimal" step="0.1" defaultValue={r.tempMin} required /></label>
              <label>Máxima<input name="temp_max" type="number" inputMode="decimal" step="0.1" defaultValue={r.tempMax} required /></label>
            </fieldset></div>
          </div>
          <div className="panel-actions"><SubmitButton>Guardar cambios</SubmitButton></div>
        </section>
      </form>

      <form action={saveReference} className="settings">
        <section className="panel" aria-labelledby="curva-t" id="curva">
          <header className="panel-head">
            <h2 id="curva-t">Curva de crecimiento de referencia</h2>
            <span className="panel-meta">{refPoints.length ? `${refPoints.length} días cargados` : "Sin cargar"}</span>
          </header>
          <p className="panel-note">
            El tablero compara el peso de cada piscina con esta curva. Si la dejas vacía, usa la mejor corrida anterior de la piscina o de la finca.
          </p>
          {refRes.error ? (
            <p className="panel-body muted">{setupHint(refRes.error, "0014_curva_referencia.sql")}</p>
          ) : (
            <div className="panel-body ref-table">
              <label>Día de cultivo y peso (g), uno por línea
                <textarea name="curva" rows={10} defaultValue={referenceTableText(refPoints)} placeholder={PLACEHOLDER} spellCheck={false} />
                <span className="field-hint">Pega dos columnas desde Excel (día y peso) o escribe "30 3,2". Para borrarla, vacía el cuadro y guarda.</span>
              </label>
              {refPoints.length > 1 && <GrowthChart title="Curva cargada" points={[]} reference={{ label: "Curva de referencia de la empresa", points: refPoints }} />}
            </div>
          )}
          {!refRes.error && <div className="panel-actions"><SubmitButton>Guardar curva</SubmitButton></div>}
        </section>
      </form>

      <form action={saveHarvestTarget} className="settings">
        <section className="panel" aria-labelledby="objetivo-t" id="objetivo">
          <header className="panel-head">
            <h2 id="objetivo-t">Cosecha estimada</h2>
            <span className="panel-meta">{String(targetG).replace(".", ",")} g</span>
          </header>
          <p className="panel-note">El Inicio estima, con el crecimiento semanal de cada piscina, la fecha en que llega a este peso. Vale para todas las piscinas de la camaronera.</p>
          {targetMissing && <p className="panel-note">Para guardar este ajuste hay que ejecutar la migración <b>0045_peso_objetivo_cosecha.sql</b> en Supabase. Mientras tanto se usan {DEFAULT_HARVEST_TARGET_G} g.</p>}
          <div className="panel-body">
            <label className="field-narrow">Peso objetivo de cosecha (g)<input name="harvest_target_g" type="number" inputMode="decimal" step="0.1" min={HARVEST_TARGET_MIN_G} max={HARVEST_TARGET_MAX_G} defaultValue={targetG} required /></label>
          </div>
          <div className="panel-actions"><SubmitButton>Guardar</SubmitButton></div>
        </section>
      </form>
      <DescargoBodegaAjustes db={supabase} cid={membership.company_id} />

      <section className="panel" aria-labelledby="conexiones-t" id="conexiones">
        <header className="panel-head">
          <h2 id="conexiones-t">Conexiones</h2>
          <span className="panel-meta">{conns.length === 1 ? "1 conexión" : `${conns.length} conexiones`}</span>
        </header>
        <p className="panel-note">
          Bases de datos PostgreSQL externas, como la del ERP. La contraseña se guarda cifrada y no se vuelve a mostrar; la prueba de conexión se hace desde el servidor de la app.
        </p>
        {connRes.error ? (
          <p className="panel-body muted">{setupHint(connRes.error, "0015_conexiones_bd.sql")}</p>
        ) : (
          <>
            {!hasCipherKey && (
              <div className="panel-body">
                <div className="notice amarillo stack" role="status">
                  <b>Falta la clave de cifrado del servidor</b>
                  <p className="small-note">Agrega la variable <code>CONEXIONES_CLAVE</code> (32 caracteres o más) en Vercel y en <code>.env.local</code>. Sin ella no se puede guardar ni probar una conexión guardada.</p>
                </div>
              </div>
            )}
            {conns.length > 0 && (
              <div className="table-wrap">
                <table className="data">
                  <thead><tr><th scope="col">Conexión</th><th scope="col" className="hide-sm">Usuario</th><th scope="col">Última prueba</th><th scope="col"><span className="sr-only">Acciones</span></th></tr></thead>
                  <tbody>
                    {conns.map((x) => (
                      <tr key={x.id}>
                        <th scope="row">{x.name}<span className="cell-sub">{x.host}:{x.port} · {x.database_name}{x.ssl_mode !== "disable" ? " · SSL" : ""}</span>
                          {x.mode === "agente" && x.agent_url && <span className="cell-sub">Por agente · {x.agent_url.replace(/^https?:\/\//, "")}</span>}</th>
                        <td className="hide-sm">{x.username}</td>
                        <td className="cell-wrap">
                          {x.last_test_at == null ? <span className="status neutral">Sin probar</span>
                            : x.last_test_ok ? <span className="status verde">Correcta</span>
                            : <span className="status rojo">Falló</span>}
                          {x.last_test_at && <span className="cell-sub">{fmtDateTime(x.last_test_at)}{!x.last_test_ok && x.last_test_message ? ` · ${x.last_test_message}` : ""}</span>}
                        </td>
                        <td className="row-actions">
                          <div className="conn-actions">
                            <form action={testSavedConnection}>
                              <input type="hidden" name="id" value={x.id} />
                              <SubmitButton className="secondary small" pending="Probando…">Probar</SubmitButton>
                            </form>
                            <Link href={`/ajustes?conexion=${x.id}#conexiones`} scroll={false} className="btn btn-ghost btn-sm">Editar</Link>
                            <form action={deleteConnection}>
                              <input type="hidden" name="id" value={x.id} />
                              <SubmitButton className="danger-ghost small" pending="Eliminando…" confirm={`¿Eliminar la conexión ${x.name}? Se borra también la contraseña guardada.`}>Eliminar</SubmitButton>
                            </form>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {conns.some((x) => x.mode !== "agente" && isPrivateHost(x.host)) && (
              <p className="panel-note panel-note-end">
                Las IP de red interna (10.x, 172.16–31.x, 192.168.x) solo se alcanzan desde un equipo de esa red. Para usarlas desde la app publicada, elige el tipo «Por agente (túnel)» e instala el agente en tu red (carpeta <code>agente/</code> del repositorio).
              </p>
            )}
            <div className="panel-actions">
              <Link href="/ajustes?conexion=nueva#conexiones" scroll={false} className="btn">Nueva conexión</Link>
            </div>
          </>
        )}
      </section>

      {!connRes.error && (conexion === "nueva" || editing) && (
        <Drawer title={editing ? `Editar ${editing.name}` : "Nueva conexión"} closeHref="/ajustes#conexiones">
          <ConnectionForm key={editing?.id ?? "nueva"} initial={editing ?? undefined} agentCols={agentCols} />
        </Drawer>
      )}
    </>
  );
}
