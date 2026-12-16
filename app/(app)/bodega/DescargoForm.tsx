"use client";
// Descargo de bodega (alimento e insumos) en una sola pantalla: cabecera, grilla con escáner y totales.
// Sin señal: busca en el último stock leído y deja el descargo en el teléfono; al volver la señal
// components/ColaDescargos.tsx lo envía y el servidor solo lo graba si el saldo del ERP alcanza.
// Teclado: Enter agrega (en el escáner) o pasa al siguiente campo; Tab navega; Supr en un campo vacío
// borra la línea; Ctrl+S guarda el borrador; Ctrl+Enter graba. Autoguardado cada 30 s.
import Link from "next/link";
import { IconClose } from "@/components/icons";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { lineStage,
  available, checkIssue, isOfflineError, CONSUMPTION_TYPES, findDuplicate, ISSUE_QUEUE_EVENT, issueLabel, issueQueueKey, KIND_LABEL, lineFromItem, lineKg, lineSubtotal,
  linesForPonds, matchItems, mergeLines, num, repeatLines, scanLookup, STATUS_LABEL, STATUS_TONE, stockCacheKey,
  type IssueHeader, type IssueLine, type IssueStatus, type QueuedIssue, type StockItem,
} from "@/lib/bodega";
import { fmtDateTime } from "@/lib/format";
import { confirmIssueAction, saveIssueAction, stockAction } from "./actions";
import { VariasPiscinas, type MultiPick } from "./VariasPiscinas";

/** Corrida activa de una piscina (1.12.001.2601 …) y sus etapas, que son los centros de costo (1.12.001.2601.30 Engorde…). */
export type CycleOption = {
  id: string; pond: string; farm_id: string | null; label: string; corrida?: string | null; stages?: { code: string; label: string }[];
  /** Sembrada; sin sembrar la corrida está en preparación (solo insumos, a 10 Preparación). */
  sown?: boolean;
  /** Sembrada con juveniles de pre-criadero: los insumos de la transferencia pueden ir a 20 (migración 0034). */
  received?: boolean;
  /** Pre-criadero: su 40 es la transferencia, no recibe insumos de pesca. */
  precria?: boolean;
  /** Nombre de la camaronera (P01 se repite entre camaroneras) y hectáreas de la piscina. */
  farm?: string | null; hectares?: number | null;
};
/** Último descargo grabado de una camaronera, para «Repetir el último descargo». */
export type LastIssue = { farm_id: string | null; doc_number: number; doc_prefix?: string | null; date: string; lines: IssueLine[] };
export type Option = { id: string; label: string };

type Props = {
  companyId: string;
  connectionId?: string | null;
  connectionCode?: string | null;
  userId: string;
  userLabel: string;
  isAdmin: boolean;
  today: string;
  issue: { id: string; doc_number: number; doc_prefix?: string | null; status: IssueStatus; created_by: string | null; requested_by_label: string } | null;
  initialHeader: IssueHeader;
  initialLines: IssueLine[];
  warehouses: (Option & { farm_id: string | null })[];
  farms: Option[];
  cycles: CycleOption[];
  closedPeriods: string[];
  initialStock: { items: StockItem[]; at: string } | { error: string } | null;
  limitUsd: number | null;
  lastIssues?: LastIssue[];
  /** Productos con «Prorratea» en Cuentas contables: pueden ir sin piscina (sin centro de costo). */
  prorrateaCodes?: string[];
};

type SaveState = "limpio" | "cambios" | "guardando" | "guardado" | "error";
type Msg = { text: string; error?: boolean; list?: string[] } | null;

const AUTOSAVE_MS = 30_000;
const fmtN = (n: number, d = 2) => n.toLocaleString("es-EC", { minimumFractionDigits: 0, maximumFractionDigits: d });
const fmtUsd = (n: number) => n.toLocaleString("es-EC", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtCost = (n: number) => n.toLocaleString("es-EC", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
const uuid = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (+c ^ (Math.random() * 16) >> (+c / 4)).toString(16));

/** Celular: pantalla angosta (mismo corte que el CSS del descargo). */
const isPhone = () => typeof window !== "undefined" && window.matchMedia("(max-width: 639px)").matches;

function load<T>(k: string): T | null {
  try { const s = localStorage.getItem(k); return s ? (JSON.parse(s) as T) : null; } catch { return null; }
}
function store(k: string, v: unknown) {
  try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch { /* memoria llena o modo privado */ }
}

export function DescargoForm(p: Props) {
  const router = useRouter();
  const connSeg = p.connectionId ? `.${p.connectionId}` : "";
  const prefKey = `acui.descargo.pref.${p.companyId}${connSeg}.${p.userId}`;
  const draftKey = (id: string | null) => `acui.descargo.copia.${p.companyId}${connSeg}.${p.userId}.${id ?? "nuevo"}`;

  const [id, setId] = useState<string | null>(p.issue?.id ?? null);
  // Id propio del descargo nuevo: si se reenvía (sin señal, sin respuesta), la base no lo duplica.
  const clientId = useRef(uuid());
  const [docNumber, setDocNumber] = useState<number | null>(p.issue?.doc_number ?? null);
  const docPrefix = p.issue ? (p.issue.doc_prefix ?? "") : (p.connectionCode ?? "");
  const status: IssueStatus = p.issue?.status ?? "borrador";
  const canEdit = status === "borrador" && (!p.issue || p.isAdmin || p.issue.created_by === p.userId);

  const [header, setHeader] = useState<IssueHeader>(p.initialHeader);
  const [lines, setLines] = useState<IssueLine[]>(p.initialLines);
  const [items, setItems] = useState<StockItem[] | null>(p.initialStock && "items" in p.initialStock ? p.initialStock.items : null);
  const [stockAt, setStockAt] = useState<string | null>(p.initialStock && "at" in p.initialStock ? p.initialStock.at : null);
  const [stockMsg, setStockMsg] = useState<string | null>(p.initialStock && "error" in p.initialStock ? p.initialStock.error : null);
  const [stockBusy, setStockBusy] = useState(false);
  /** El stock viene de lo guardado en el teléfono (sin señal). */
  const [stockCached, setStockCached] = useState(false);
  const [scan, setScan] = useState("");
  /** Agregar el producto a una piscina o a varias en un paso. */
  const [target, setTarget] = useState<"una" | "varias">("una");
  const [multiItem, setMultiItem] = useState<StockItem | null>(null);
  const [hi, setHi] = useState(0);
  const [saveState, setSaveState] = useState<SaveState>("limpio");
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState<"" | "guardar" | "confirmar">("");
  const [tried, setTried] = useState(false);
  const scanRef = useRef<HTMLInputElement>(null);
  const scanBoxRef = useRef<HTMLDivElement>(null);
  // En el celular el foco automático no abre el teclado y solo escondería la barra de abajo: ahí no se fuerza.
  const focusScan = () => { if (!isPhone()) scanRef.current?.focus(); };
  /** Celular: la cabecera se pliega en una línea cuando ya tiene bodega, para dejar sitio al buscador y las líneas. */
  const [headOpen, setHeadOpen] = useState(false);
  const dirty = useRef(false);
  const started = useRef(false);
  const loadedFor = useRef<string | null>(p.initialStock && "items" in p.initialStock ? p.initialHeader.warehouse_id : null);

  const cycleById = useMemo(() => new Map(p.cycles.map((c) => [c.id, c])), [p.cycles]);
  const itemMap = useMemo(() => new Map((items ?? []).map((i) => [i.code, i])), [items]);
  const openCycles = useMemo(() => new Set(p.cycles.map((c) => c.id)), [p.cycles]);
  // Elegida la camaronera, solo sus piscinas con corrida activa.
  const farmCycles = useMemo(() => (header.farm_id ? p.cycles.filter((c) => c.farm_id === header.farm_id) : p.cycles), [p.cycles, header.farm_id]);
  const cycleFarm = useMemo(() => new Map(p.cycles.map((c) => [c.id, c.farm_id])), [p.cycles]);
  const unsownCycles = useMemo(() => new Set(p.cycles.filter((c) => c.sown === false).map((c) => c.id)), [p.cycles]);
  const farmName = useMemo(() => new Map(p.farms.map((f) => [f.id, f.label])), [p.farms]);
  const prorratea = useMemo(() => new Set(p.prorrateaCodes ?? []), [p.prorrateaCodes]);
  const check = useMemo(
    () => checkIssue(header, lines, itemMap, { today: p.today, isAdmin: p.isAdmin, limitUsd: p.limitUsd, closedPeriods: p.closedPeriods, openCycles, unsownCycles, cycleFarm, farmName, prorratea }),
    [header, lines, itemMap, p.today, p.isAdmin, p.limitUsd, p.closedPeriods, openCycles, unsownCycles, cycleFarm, farmName, prorratea],
  );
  const suggestions = useMemo(() => (items && scan.trim() ? matchItems(items, scan) : []), [items, scan]);

  // Al abrir: recupera la copia del equipo (si es más nueva) y la última selección del usuario.
  useEffect(() => {
    if (!canEdit) { started.current = true; return; }
    const copy = load<{ header: IssueHeader; lines: IssueLine[]; at: string }>(draftKey(p.issue?.id ?? null));
    if (copy && (JSON.stringify(copy.lines) !== JSON.stringify(p.initialLines) || JSON.stringify(copy.header) !== JSON.stringify(p.initialHeader))) {
      setHeader(copy.header);
      setLines(copy.lines);
      dirty.current = true;
      setSaveState("cambios");
      setMsg({ text: `Se recuperó lo que escribiste en este equipo el ${fmtDateTime(copy.at)}. Guárdalo para no perderlo.` });
    } else if (!p.issue) {
      const pref = load<Partial<IssueHeader>>(prefKey);
      if (pref) setHeader((h) => ({
        ...h,
        warehouse_id: h.warehouse_id || (p.warehouses.some((w) => w.id === pref.warehouse_id) ? pref.warehouse_id! : ""),
        farm_id: h.farm_id || (p.farms.some((f) => f.id === pref.farm_id) ? pref.farm_id! : ""),
        consumption_type: pref.consumption_type ?? h.consumption_type,
      }));
    }
    started.current = true;
    focusScan();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const refreshStock = useCallback(async (warehouseId: string) => {
    if (!warehouseId) return;
    setStockBusy(true);
    let offline = false;
    const r = await stockAction(warehouseId).catch(() => { offline = true; return { ok: false as const, message: "No hubo respuesta del servidor al leer el stock" }; });
    setStockBusy(false);
    loadedFor.current = warehouseId;
    const cacheKey = stockCacheKey(p.companyId, warehouseId, p.connectionId);
    if (r.ok) {
      setItems(r.items); setStockAt(r.at); setStockMsg(null); setStockCached(false);
      store(cacheKey, { items: r.items, at: r.at });
      return;
    }
    // Sin señal: el último stock leído en este teléfono, para poder armar el descargo.
    const cached = offline || !navigator.onLine ? load<{ items: StockItem[]; at: string }>(cacheKey) : null;
    if (cached) { setItems(cached.items); setStockAt(cached.at); setStockMsg(null); setStockCached(true); }
    else { setItems(null); setStockMsg(r.message); setStockCached(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // El stock que trae la página también queda en el teléfono.
  useEffect(() => {
    if (canEdit && p.initialStock && "items" in p.initialStock && p.initialHeader.warehouse_id)
      store(stockCacheKey(p.companyId, p.initialHeader.warehouse_id, p.connectionId), p.initialStock);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (canEdit && header.warehouse_id && loadedFor.current !== header.warehouse_id) refreshStock(header.warehouse_id);
  }, [header.warehouse_id, canEdit, refreshStock]);

  // El costo de cada línea es el promedio actual del ERP (al confirmar se vuelve a leer).
  useEffect(() => {
    if (!canEdit || !items) return;
    const cost = new Map(items.filter((i) => i.unitCost != null).map((i) => [i.code, String(i.unitCost)]));
    setLines((ls) => (ls.some((l) => cost.has(l.item_code) && cost.get(l.item_code) !== l.unit_cost)
      ? ls.map((l) => (cost.has(l.item_code) ? { ...l, unit_cost: cost.get(l.item_code)! } : l)) : ls));
  }, [items, canEdit]);

  // Cada cambio: copia en el equipo y marca pendiente de guardar.
  useEffect(() => {
    if (!started.current || !canEdit || !dirty.current) return;
    store(draftKey(id), { header, lines, at: new Date().toISOString() });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [header, lines]);

  const touch = () => { dirty.current = true; setSaveState("cambios"); setMsg((m) => (m?.list ? null : m)); };
  const setH = <K extends keyof IssueHeader>(k: K, v: IssueHeader[K]) => { touch(); setHeader((h) => ({ ...h, [k]: v })); };
  /** Al cambiar la camaronera, las líneas con una piscina de otra camaronera quedan sin piscina (P01 se repite entre camaroneras). */
  const setFarm = (farmId: string) => {
    setH("farm_id", farmId);
    if (farmId) setLines((ls) => ls.map((l) => (l.cycle_id && cycleFarm.get(l.cycle_id) !== farmId ? { ...l, cycle_id: "" } : l)));
  };
  const setLine = (key: string, patch: Partial<IssueLine>) => { touch(); setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l))); };
  const removeLine = (key: string) => { touch(); setLines((ls) => ls.filter((l) => l.key !== key)); focusScan(); };
  // Foco inmediato (sin esperar un cuadro): el escáner y el teclado rápido no deben adelantarse.
  const focusField = (key: string, f: string) => {
    const el = document.querySelector<HTMLElement>(`[data-line="${key}"][data-f="${f}"]`);
    el?.focus(); if (el instanceof HTMLInputElement) el.select();
  };

  function addItem(it: StockItem) {
    if (target === "varias") {
      flushSync(() => { setMultiItem(it); setScan(""); setHi(0); });
      document.getElementById("multi-title")?.scrollIntoView({ block: "nearest" });
      return;
    }
    const prev = lines[lines.length - 1];
    const lastCycle = prev?.cycle_id || load<{ cycle_id?: string }>(prefKey)?.cycle_id || "";
    // Un producto que se prorratea empieza sin piscina (sin centro de costo); se puede elegir una si va directo.
    const line = lineFromItem(it, uuid(), !prorratea.has(it.code) && farmCycles.some((c) => c.id === lastCycle) ? lastCycle : "");
    touch();
    flushSync(() => {
      setLines((ls) => [...ls, line]);
      setScan("");
      setHi(0);
    });
    // En el celular, si la piscina ya vino puesta, el teclado numérico se abre directo en la cantidad.
    const phone = isPhone();
    focusField(line.key, phone && line.cycle_id ? "qty" : "cycle");
    if (phone) document.querySelector(`[data-line="${line.key}"][data-f="${line.cycle_id ? "qty" : "cycle"}"]`)?.closest("tr")?.scrollIntoView({ block: "center" });
  }

  /** Una línea por piscina elegida en «Varias piscinas». */
  function addMulti(picks: MultiPick, kgPerUnit: number | null) {
    if (!multiItem) return;
    const add = linesForPonds(multiItem, picks, kgPerUnit, uuid);
    touch();
    setLines((ls) => [...ls, ...add]);
    setMultiItem(null);
    setMsg({ text: `Se agregaron ${add.length} línea${add.length === 1 ? "" : "s"} de ${multiItem.name}. Revisa cada una antes de grabar.` });
    focusScan();
  }

  // «Repetir el último descargo» de la camaronera elegida (o el último de todos).
  const lastIssue = p.lastIssues?.length ? (header.farm_id ? p.lastIssues.find((x) => x.farm_id === header.farm_id) : p.lastIssues[0]) ?? null : null;
  function repeatLast() {
    if (!lastIssue || !items) return;
    const r = repeatLines(lastIssue.lines, itemMap, openCycles, uuid);
    if (!r.lines.length) return setMsg({ text: `Ninguna línea de ${issueLabel(lastIssue.doc_number, lastIssue.doc_prefix)} se puede repetir: las corridas se cerraron o los productos no están en esta bodega.`, error: true });
    touch();
    setLines(r.lines);
    setMsg({ text: `Se copiaron ${r.lines.length} línea${r.lines.length === 1 ? "" : "s"} de ${issueLabel(lastIssue.doc_number, lastIssue.doc_prefix)} (${lastIssue.date.split("-").reverse().join("/")}) con el costo de hoy.${r.dropped ? ` ${r.dropped} no se copiaron (corrida cerrada o producto sin stock en esta bodega).` : ""} Ajusta lo que cambió.` });
  }

  function onScanKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") { e.preventDefault(); setHi((h) => Math.min(h + 1, Math.max(suggestions.length - 1, 0))); return; }
    if (e.key === "ArrowUp") { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)); return; }
    if (e.key === "Escape") { setScan(""); return; }
    if (e.key !== "Enter" || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    if (!scan.trim()) return;
    if (!items) return setMsg({ text: stockMsg ?? "Elige la bodega para buscar productos.", error: true });
    const exact = scanLookup(items, scan);
    const pick = exact ?? suggestions[hi];
    if (pick) addItem(pick);
    else setMsg({ text: `No se encontró «${scan.trim()}» en la bodega.`, error: true });
  }

  function setCycle(key: string, cycleId: string) {
    setLine(key, { cycle_id: cycleId });
    if (cycleId) store(prefKey, { ...(load<object>(prefKey) ?? {}), cycle_id: cycleId });
  }

  /** Opciones de piscina: con una camaronera, sus piscinas activas; con «Todas», todas, agrupadas por camaronera. */
  const pondOptions = (current: string) => {
    const list = farmCycles.some((c) => c.id === current) || !current ? farmCycles : [...farmCycles, ...p.cycles.filter((c) => c.id === current)];
    if (header.farm_id) return list.map((c) => <option key={c.id} value={c.id}>{c.label}</option>);
    const groups = new Map<string, CycleOption[]>();
    for (const c of list) {
      const g = p.farms.find((f) => f.id === c.farm_id)?.label ?? "Sin camaronera";
      groups.set(g, [...(groups.get(g) ?? []), c]);
    }
    return [...groups].map(([g, cs]) => <optgroup key={g} label={g}>{cs.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</optgroup>);
  };

  /** Teclas dentro de la grilla: Enter avanza; Supr en un campo vacío borra la línea. */
  function onCellKey(e: React.KeyboardEvent<HTMLInputElement | HTMLSelectElement>, key: string, f: "cycle" | "qty" | "kg" | "cost") {
    if (e.key === "Delete" && (f === "cycle" || !e.currentTarget.value)) { e.preventDefault(); removeLine(key); return; }
    if (e.key !== "Enter" || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    if (f === "cycle") focusField(key, "qty");
    // Si la unidad del ERP no es kg, los kg se escriben a mano.
    else if (f === "qty" && (() => { const l = lines.find((x) => x.key === key); return l && l.kind !== "insumo" && l.unit !== "kg"; })()) focusField(key, "kg");
    else scanRef.current?.focus();
  }

  const save = useCallback(async (reason: "manual" | "auto") => {
    if (!canEdit || busy) return null;
    if (!header.warehouse_id && !lines.length) return null;
    setBusy("guardar");
    setSaveState("guardando");
    const r = await saveIssueAction(id, header, lines, clientId.current).catch(() => ({ ok: false as const, message: "No hubo respuesta del servidor: revisa la señal y vuelve a guardar" }));
    setBusy("");
    if (!r.ok) {
      setSaveState("error");
      if (reason === "manual") setMsg({ text: r.message, error: true });
      return null;
    }
    dirty.current = false;
    store(draftKey(id), null);
    store(draftKey(r.id), null);
    if (!id) window.history.replaceState(null, "", `/bodega/descargo/${r.id}`);
    setId(r.id);
    setDocNumber(r.doc_number);
    setSavedAt(r.saved_at);
    setSaveState("guardado");
    store(prefKey, { ...(load<object>(prefKey) ?? {}), warehouse_id: header.warehouse_id, farm_id: header.farm_id, area: header.area, consumption_type: header.consumption_type });
    if (reason === "manual") setMsg({ text: `Borrador ${issueLabel(r.doc_number, docPrefix)} guardado. No afecta el stock.` });
    return r;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canEdit, busy, id, header, lines]);

  // Autoguardado cada 30 s si hay cambios.
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    if (!canEdit) return;
    const t = window.setInterval(() => { if (dirty.current) saveRef.current("auto"); }, AUTOSAVE_MS);
    return () => window.clearInterval(t);
  }, [canEdit]);

  async function confirm() {
    if (!canEdit || busy) return;
    setTried(true);
    if (check.blocking.length) {
      setMsg({ text: "Corrige antes de grabar:", error: true, list: check.blocking });
      const bad = lines.find((l) => check.lines[l.key]?.errors.length);
      if (bad) {
        const f = check.lines[bad.key].field;
        focusField(bad.key, f.cycle ? "cycle" : f.qty || f.item ? "qty" : f.kg ? "kg" : "cost");
      }
      return;
    }
    if (check.warnings.length && !window.confirm(`Revisa antes de grabar:\n\n${check.warnings.map((w) => `• ${w}`).join("\n")}\n\n¿Grabar de todas formas?`)) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return keepOnPhone();
    setBusy("confirmar");
    setMsg(null);
    let r: Awaited<ReturnType<typeof confirmIssueAction>>;
    try {
      r = await confirmIssueAction(id, header, lines, clientId.current);
    } catch (e) {
      setBusy("");
      // Sin señal de verdad: queda en el teléfono y se reenvía sin duplicarse.
      if (isOfflineError(e)) { keepOnPhone(); return; }
      setMsg({ text: `El servidor no respondió bien al grabar (${e instanceof Error ? e.message : String(e)}). El descargo sigue aquí: vuelve a intentar. Si se repite, recarga la página.`, error: true });
      return;
    }
    setBusy("");
    if (!r.ok) {
      if (r.id) {
        if (!id) window.history.replaceState(null, "", `/bodega/descargo/${r.id}`);
        setId(r.id); setDocNumber(r.doc_number ?? null); dirty.current = false; setSaveState("guardado"); setSavedAt(new Date().toISOString());
        store(draftKey(null), null);
      }
      if (r.items) { setItems(r.items); setStockAt(new Date().toISOString()); }
      setMsg({ text: r.message, error: true });
      return;
    }
    store(draftKey(id), null);
    store(draftKey(r.id), null);
    store(draftKey(null), null);
    dirty.current = false;
    router.replace(`/bodega/descargo/${r.id}?ok=${encodeURIComponent(`${issueLabel(r.doc_number, docPrefix)} grabado: ${r.lines} línea${r.lines === 1 ? "" : "s"}`)}`);
    router.refresh();
  }

  /** Sin señal: el descargo queda en el teléfono y el formulario queda listo para otro. */
  function keepOnPhone() {
    const key = issueQueueKey(p.companyId, p.userId, p.connectionId);
    const queue = load<QueuedIssue[]>(key) ?? [];
    const entry: QueuedIssue = {
      clientId: id ?? clientId.current,
      id,
      connectionId: p.connectionId ?? null,
      header,
      lines,
      at: new Date().toISOString(),
    };
    store(key, [...queue.filter((q) => q.clientId !== entry.clientId), entry]);
    window.dispatchEvent(new Event(ISSUE_QUEUE_EVENT));
    store(draftKey(id), null);
    store(draftKey(null), null);
    dirty.current = false;
    clientId.current = uuid();
    setId(null); setDocNumber(null); setLines([]); setTried(false); setSaveState("limpio");
    setMsg({ text: `Sin señal: el descargo quedó guardado en este teléfono (${queue.length + 1} pendiente${queue.length ? "s" : ""}). Se graba solo cuando vuelva la señal, después de revisar el saldo en el ERP.` });
    focusScan();
  }

  async function saveAndNew() {
    const r = await save("manual");
    if (!r) return;
    router.push(`/bodega/descargo/nuevo?n=${Date.now()}`);
    router.refresh();
  }

  function cancel() {
    if (dirty.current && !window.confirm("Hay cambios sin guardar. ¿Salir sin guardarlos? (Quedan en este equipo.)")) return;
    router.push("/bodega");
  }

  // Atajos globales.
  const confirmRef = useRef(confirm);
  confirmRef.current = confirm;
  useEffect(() => {
    if (!canEdit) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); saveRef.current("manual"); }
      else if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); confirmRef.current(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canEdit]);

  // Avisa al cerrar la pestaña con cambios sin guardar (igual quedan en el equipo).
  useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => { if (dirty.current) e.preventDefault(); };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, []);

  const showErr = (key: string, f: "item" | "cycle" | "qty" | "kg" | "cost") => {
    if (!canEdit) return undefined;
    const err = check.lines[key]?.field[f === "cost" ? "unit_cost" : f];
    // Los faltantes se marcan al intentar confirmar; el stock y los rangos, en vivo.
    if (!err || (!tried && /^(Escribe|Elige|Faltan)/.test(err))) return undefined;
    return err;
  };

  const usedByItem = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of lines) m.set(l.item_code, (m.get(l.item_code) ?? 0) + (num(l.qty) ?? 0));
    return m;
  }, [lines]);

  const t = check.totals;
  // Plegada solo en el celular (CSS) y solo si la cabecera está completa y sin errores.
  const headFolded = canEdit && !headOpen && !!header.warehouse_id && !check.header.date && !(tried && check.header.warehouse_id);
  const fmtDay = (d: string) => d.split("-").reverse().join("/");
  const saveLabel = saveState === "guardando" ? "Guardando…"
    : saveState === "guardado" && savedAt ? `Guardado a las ${new Date(savedAt).toLocaleTimeString("es-EC", { hour: "2-digit", minute: "2-digit" })}`
    : saveState === "cambios" ? "Cambios sin guardar"
    : saveState === "error" ? "No se pudo guardar: reintenta con Ctrl+S"
    : id ? "Sin cambios" : "Nuevo";

  return (
    <div className="issue">
      <div className="page-head">
        <div>
          <p className="crumbs"><Link href="/bodega">Bodega</Link> › Descargo de bodega</p>
          <div className="title-with-status">
            <h1>{issueLabel(docNumber, docPrefix)}</h1>
            {p.connectionCode && <span className={`conn-badge conn-badge--${p.connectionCode === "PL" ? "alt" : "primary"} conn-badge--sm`}>{p.connectionCode}</span>}
            <span className={`status ${STATUS_TONE[status]}`}>{STATUS_LABEL[status]}</span>
            {canEdit && <span className={`save-state is-${saveState}`} role="status" aria-live="polite">{saveLabel}</span>}
          </div>
          <p className="page-sub">Solicitante: {p.issue?.requested_by_label ?? p.userLabel}</p>
        </div>
      </div>

      {msg && (
        <div className={`flash ${msg.error ? "flash-error" : "flash-ok"}`} role={msg.error ? "alert" : "status"}>
          {msg.text}
          {msg.list && <ul className="issue-errors">{msg.list.map((m) => <li key={m}>{m}</li>)}</ul>}
        </div>
      )}

      <section className="panel">
        {headFolded && (
          <div className="issue-head-sum">
            <p>
              <b>{fmtDay(header.date)}</b>
              {" · "}{p.warehouses.find((w) => w.id === header.warehouse_id)?.label ?? "Bodega"}
              {" · "}{header.farm_id ? farmName.get(header.farm_id) : "Todas las camaroneras"}
              {header.consumption_type !== "alimentacion" && <>{" · "}{CONSUMPTION_TYPES.find(([v]) => v === header.consumption_type)?.[1]}</>}
              {header.notes && <>{" · "}{header.notes}</>}
            </p>
            <button type="button" className="secondary small" onClick={() => setHeadOpen(true)}>Cambiar</button>
          </div>
        )}
        <fieldset className={`bulk-common issue-head${headFolded ? " is-folded" : ""}`} disabled={!canEdit}>
          <legend className="sr-only">Cabecera</legend>
          <label className="issue-docno">N° documento<input value={issueLabel(docNumber, docPrefix)} readOnly tabIndex={-1} /></label>
          <label>Fecha
            <input type="date" value={header.date} aria-invalid={!!check.header.date || undefined} onChange={(e) => setH("date", e.target.value)} />
            {check.header.date && <span className="field-error">{check.header.date}</span>}
          </label>
          <label>Bodega origen
            <select value={header.warehouse_id} aria-invalid={(tried && !!check.header.warehouse_id) || undefined}
              onChange={(e) => {
                const w = p.warehouses.find((x) => x.id === e.target.value);
                setH("warehouse_id", e.target.value);
                if (w?.farm_id && !header.farm_id) setFarm(w.farm_id);
              }}>
              <option value="">Elegir…</option>
              {p.warehouses.map((w) => <option key={w.id} value={w.id}>{w.label}</option>)}
            </select>
            {tried && check.header.warehouse_id && <span className="field-error">{check.header.warehouse_id}</span>}
          </label>
          <label>Camaronera
            <select value={header.farm_id} onChange={(e) => setFarm(e.target.value)}>
              <option value="">Todas</option>
              {p.farms.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
            </select>
          </label>
          <label>Tipo de consumo
            <select value={header.consumption_type} onChange={(e) => setH("consumption_type", e.target.value as IssueHeader["consumption_type"])}>
              {CONSUMPTION_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </label>
          <label className="issue-notes">Observaciones<input value={header.notes} placeholder="Opcional" onChange={(e) => setH("notes", e.target.value)} /></label>
        </fieldset>

        {canEdit && (
          <div className="multi-bar">
            <div className="seg-switch" role="group" aria-label="Agregar el producto a">
              <button type="button" aria-pressed={target === "una"} onClick={() => { setTarget("una"); setMultiItem(null); }}>Una piscina</button>
              <button type="button" aria-pressed={target === "varias"} onClick={() => setTarget("varias")}>Varias piscinas</button>
            </div>
            {lines.length === 0 && lastIssue && (
              <button type="button" className="secondary" disabled={!items} onClick={repeatLast}
                title="Copia piscinas, productos y cantidades; el costo es el de hoy">
                Repetir el último descargo ({issueLabel(lastIssue.doc_number, lastIssue.doc_prefix)} · {lastIssue.date.split("-").reverse().join("/")} · {lastIssue.lines.length} línea{lastIssue.lines.length === 1 ? "" : "s"})
              </button>
            )}
          </div>
        )}

        {canEdit && (
          <div className="scan-box" ref={scanBoxRef}>
            <label className="scan-label" htmlFor="scan">Escanear o buscar producto <span className="help hide-sm">código, código de barras o nombre · Enter {target === "varias" ? "elige las piscinas" : "agrega"}</span></label>
            <div className="scan-row">
              <input
                id="scan" ref={scanRef} value={scan} autoComplete="off" spellCheck={false} enterKeyHint="enter"
                placeholder={items ? `${items.length} productos en la bodega` : header.warehouse_id ? "Cargando stock del ERP…" : "Elige la bodega primero"}
                role="combobox" aria-expanded={suggestions.length > 0} aria-controls="scan-list" aria-autocomplete="list"
                aria-activedescendant={suggestions[hi] ? `opt-${suggestions[hi].code}` : undefined}
                onChange={(e) => { setScan(e.target.value); setHi(0); }} onKeyDown={onScanKey}
                // Celular: el buscador sube al tope para que la lista de productos no quede debajo del teclado.
                onFocus={() => { if (isPhone()) window.setTimeout(() => scanBoxRef.current?.scrollIntoView({ block: "start", behavior: "smooth" }), 300); }}
              />
              <button type="button" className="secondary" disabled={!header.warehouse_id || stockBusy} onClick={() => refreshStock(header.warehouse_id)}>
                {stockBusy ? <><span className="spinner" aria-hidden="true" />Leyendo…</> : <><span className="hide-sm">Actualizar stock</span><span className="only-sm">Actualizar</span></>}
              </button>
            </div>
            {suggestions.length > 0 && (
              <ul id="scan-list" role="listbox" className="scan-list">
                {suggestions.map((s, i) => {
                  const av = available(s);
                  return (
                    <li key={s.code} id={`opt-${s.code}`} role="option" aria-selected={i === hi} className={i === hi ? "is-active" : ""}
                      onMouseDown={(e) => { e.preventDefault(); addItem(s); }}>
                      <span className="scan-code">{s.code}</span>
                      <span className="scan-name">{s.name}{s.category && <span className="cell-sub">{[s.line, s.category].filter(Boolean).join(" · ")}</span>}</span>
                      <span className="scan-stock">{av == null ? "sin stock en ERP" : `${fmtN(av, 3)} ${s.unitName}`}</span>
                    </li>
                  );
                })}
              </ul>
            )}
            <p className="scan-meta">
              {stockMsg ? <span className="error">{stockMsg}</span>
                : stockAt && stockCached ? <span className="warn">Sin señal: stock leído del ERP {fmtDateTime(stockAt)}. Al grabar queda en el teléfono y, al volver la señal, se graba solo si el saldo del ERP alcanza.</span>
                : stockAt ? <>Stock y costo del ERP leídos {fmtDateTime(stockAt)}, tal cual, en la unidad del ERP.</>
                : null}
            </p>
          </div>
        )}

        {canEdit && multiItem && (
          <VariasPiscinas item={multiItem} cycles={farmCycles} farms={p.farms} used={usedByItem.get(multiItem.code) ?? 0}
            onAdd={addMulti} onCancel={() => { setMultiItem(null); focusScan(); }} />
        )}

        <div className="panel-head">
          <h2>Detalle</h2><span className="count">{t.count}</span>
        </div>
        {lines.length === 0 ? (
          <p className="panel-body muted">{canEdit ? "Escanea o busca un producto para agregar la primera línea." : "Sin líneas."}</p>
        ) : (
          <div className="bulk-scroll">
            <table className="data bulk-table issue-table">
              <thead>
                <tr>
                  <th>#</th><th>Producto</th><th>Piscina</th><th>Etapa</th><th className="num">Cantidad</th><th className="num">kg</th>
                  <th className="num">Costo unit. USD</th><th className="num">Subtotal USD</th><th className="num col-avail">Disponible</th>{canEdit && <th><span className="sr-only">Quitar</span></th>}
                </tr>
              </thead>
              <tbody>
                {lines.map((l, idx) => {
                  // Un descargo ya confirmado (solo lectura) no se vuelve a validar contra el stock de hoy.
                  const c = canEdit ? check.lines[l.key] : undefined;
                  const it = itemMap.get(l.item_code);
                  const av = it ? available(it) : null;
                  const over = av != null && (usedByItem.get(l.item_code) ?? 0) > av + 0.0005;
                  const errs = (["item", "cycle", "qty", "kg", "cost"] as const).map((f) => showErr(l.key, f)).filter(Boolean) as string[];
                  const dup = findDuplicate(lines.slice(0, idx), l.item_code, l.cycle_id);
                  const unitLabel = l.unit_name;
                  const erpCost = it?.unitCost != null;
                  return (
                    <tr key={l.key} className={errs.length ? "is-bad" : c?.warnings.length ? "is-warn" : ""}>
                      <td data-l="#" className="num">{idx + 1}</td>
                      <th scope="row">
                        {l.item_name}
                        <span className="row-note">{l.item_code} · {unitLabel} · {KIND_LABEL[l.kind ?? "alimento"]}</span>
                        {(errs.length > 0 || (c?.warnings.length ?? 0) > 0) && (
                          <span className={`row-msg ${errs.length ? "error" : "warn"}`}>
                            {[...errs, ...(c?.warnings ?? [])].join(" · ")}
                            {dup && canEdit && (
                              <button type="button" className="link-btn" onClick={() => {
                                touch();
                                setLines((ls) => ls.filter((x) => x.key !== l.key).map((x) => (x.key === dup.key ? mergeLines(x, l) : x)));
                              }}>Sumar a la línea {lines.indexOf(dup) + 1}</button>
                            )}
                          </span>
                        )}
                      </th>
                      <td data-l="Piscina">
                        {canEdit ? (
                          <select className="issue-pond" data-line={l.key} data-f="cycle" aria-label={`Piscina de la línea ${idx + 1}`}
                            value={l.cycle_id} aria-invalid={!!showErr(l.key, "cycle") || undefined}
                            onChange={(e) => setCycle(l.key, e.target.value)} onKeyDown={(e) => onCellKey(e, l.key, "cycle")}>
                            <option value="">{prorratea.has(l.item_code) ? "Sin centro de costo (prorratea)" : "Elegir…"}</option>
                            {pondOptions(l.cycle_id)}
                          </select>
                        ) : (cycleById.get(l.cycle_id)?.pond ?? (l.cycle_id ? "—" : "Sin centro de costo"))}
                        {(cycleById.get(l.cycle_id)?.farm || cycleById.get(l.cycle_id)?.corrida) && (
                          <span className="cell-sub">{[cycleById.get(l.cycle_id)?.farm, cycleById.get(l.cycle_id)?.corrida].filter(Boolean).join(" · ")}</span>
                        )}
                      </td>
                      <td data-l="Etapa">
                        {(() => {
                          const cy = cycleById.get(l.cycle_id);
                          const stages = cy?.stages ?? [];
                          const labelOf = (code: string) => stages.find((s) => s.code === code)?.label ?? code;
                          if (!canEdit) return l.cycle_id ? labelOf(l.phase_code) : "Prorratea";
                          if (!l.cycle_id) return <span className="muted">{prorratea.has(l.item_code) ? "Prorratea" : "Elige la piscina"}</span>;
                          // Alimento solo a Engorde; insumo sin sembrar solo a Preparación; sembrada, Preparación o Engorde.
                          const stage = lineStage(l.kind, cy?.sown !== false, l.phase_code, cy?.received, cy?.precria);
                          if (l.kind !== "insumo" || cy?.sown === false) return labelOf(stage);
                          return (
                            <select className="issue-stage" data-line={l.key} data-f="stage" aria-label={`Etapa de la línea ${idx + 1}`}
                              value={stage} onChange={(e) => setLine(l.key, { phase_code: e.target.value })}>
                              {[...(cy?.received ? ["10", "20", "30"] : ["10", "30"]), ...(cy?.precria ? [] : ["40"])].map((code) => <option key={code} value={code}>{labelOf(code)}</option>)}
                            </select>
                          );
                        })()}
                      </td>
                      <td data-l="Cantidad" className="num">
                        {canEdit ? (
                          <input inputMode="decimal" data-line={l.key} data-f="qty" aria-label={`Cantidad de la línea ${idx + 1} en ${unitLabel}`}
                            value={l.qty} aria-invalid={!!showErr(l.key, "qty") || undefined}
                            onChange={(e) => setLine(l.key, { qty: e.target.value })} onKeyDown={(e) => onCellKey(e, l.key, "qty")} />
                        ) : fmtN(num(l.qty) ?? 0, 3)}
                      </td>
                      <td data-l="kg" className="num">
                        {l.kind === "insumo" ? <span className="muted" title="Insumo: no es alimento, no lleva kg">—</span> : canEdit && l.unit !== "kg" ? (
                          <input inputMode="decimal" data-line={l.key} data-f="kg" aria-label={`Kilos de la línea ${idx + 1}`}
                            value={l.kg} aria-invalid={!!showErr(l.key, "kg") || undefined}
                            onChange={(e) => setLine(l.key, { kg: e.target.value })} onKeyDown={(e) => onCellKey(e, l.key, "kg")} />
                        ) : fmtN(lineKg(l) ?? 0)}
                      </td>
                      <td data-l="Costo unit." className="num">
                        {canEdit && !erpCost ? (
                          <input inputMode="decimal" data-line={l.key} data-f="cost" aria-label={`Costo unitario de la línea ${idx + 1}`}
                            value={l.unit_cost} aria-invalid={!!showErr(l.key, "cost") || undefined}
                            onChange={(e) => setLine(l.key, { unit_cost: e.target.value })} onKeyDown={(e) => onCellKey(e, l.key, "cost")} />
                        ) : fmtCost(num(l.unit_cost) ?? 0)}
                      </td>
                      <td data-l="Subtotal" className="num calc">{fmtUsd(lineSubtotal(l))}</td>
                      <td data-l="Disponible" className={`num calc col-avail${over ? " error" : ""}`}>
                        {canEdit ? (av == null ? "—" : fmtN(av, 3)) : ""}
                      </td>
                      {canEdit && (
                        <td className="row-actions">
                          <button type="button" className="icon-btn" aria-label={`Quitar la línea ${idx + 1}`} title="Quitar (Supr en un campo vacío)" onClick={() => removeLine(l.key)}><IconClose size={18} /></button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Totales como en una factura: resumen a la derecha y el total en grande. */}
        <dl className={`issue-totals${canEdit ? " has-foot-total" : ""}`} aria-label="Totales del descargo">
          <div><dt>Líneas</dt><dd>{t.count}</dd></div>
          <div><dt>Cantidad</dt><dd>{fmtN(t.qty, 3)}</dd></div>
          <div><dt>Kilos</dt><dd>{fmtN(t.kg)} kg</dd></div>
          <div className="issue-total"><dt>Total USD</dt><dd>{fmtUsd(t.usd)}</dd></div>
          {p.limitUsd != null && !p.isAdmin && <div className="issue-limit"><dt>Tu tope</dt><dd>USD {fmtUsd(p.limitUsd)}</dd></div>}
        </dl>

        <div className="bulk-foot issue-foot">
          {canEdit ? (
            <div className="issue-actions">
              <p className="issue-foot-total only-sm" aria-hidden="true">{t.count} línea{t.count === 1 ? "" : "s"} · {fmtN(t.kg)} kg · <b>USD {fmtUsd(t.usd)}</b></p>
              <button type="button" className="secondary btn-lg hide-sm" disabled={!!busy} onClick={cancel}>Cancelar</button>
              <button type="button" className="secondary btn-lg" disabled={!!busy} onClick={() => save("manual")}>
                {busy === "guardar" ? <><span className="spinner" aria-hidden="true" />Guardando…</> : <><span className="hide-sm">Guardar borrador</span><span className="only-sm">Borrador</span> <kbd>Ctrl+S</kbd></>}
              </button>
              <button type="button" className="secondary btn-lg hide-sm" disabled={!!busy} onClick={saveAndNew}>Guardar y nuevo</button>
              {id && <Link className="btn btn-ghost btn-lg hide-sm" href={`/bodega/descargo/${id}/imprimir`} target="_blank">Imprimir o PDF</Link>}
              <button type="button" className="btn-lg" disabled={!!busy || !items} onClick={confirm}>
                {busy === "confirmar" ? <><span className="spinner" aria-hidden="true" />Grabando…</> : <>Grabar <kbd>Ctrl+Enter</kbd></>}
              </button>
            </div>
          ) : (
            <div className="issue-actions">
              {id && <Link className="btn btn-ghost" href={`/bodega/descargo/${id}/imprimir`} target="_blank">Imprimir o PDF</Link>}
              <Link className="btn" href="/bodega/descargo/nuevo">Nuevo descargo</Link>
            </div>
          )}
        </div>
        {canEdit && check.warnings.length > 0 && (
          <ul className="bulk-msgs" aria-live="polite">{check.warnings.map((w) => <li key={w} className="warn">{w}</li>)}</ul>
        )}
      </section>
    </div>
  );
}
