"use client";

import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
  Text, Paper, Group, Badge, Button, Stack, Loader, Center,
  ThemeIcon, ActionIcon, Box, Title, Progress, SimpleGrid, HoverCard, Menu, Checkbox,
} from "@mantine/core";
import {
  IconArrowLeft, IconTarget, IconBulb,
  IconEdit, IconTrash, IconPlus, IconChevronRight, IconChevronDown,
  IconChartBarPopular, IconFolderOpen,
  IconCheck, IconAlertTriangle, IconX, IconFlag, IconCheckbox, IconNotes,
} from "@tabler/icons-react";
import { modals } from "@mantine/modals";
import { showNotification } from "@mantine/notifications";
import axios from "axios";
import { useRouter, useParams } from "next/navigation";
import { useRole } from "@/app/context/RoleContext";
import { useViewPermission } from "@/app/hooks/useViewPermission";
import type { Macroproyecto, Proyecto, Accion, Indicador, DashboardResumen } from "../types";
import { PDI_ROUTES } from "../api";
import { getIndicadorIdDevuelto, getMotivoDevolucion, type ReporteDevuelto } from "../components/AlertasDevoluciones";
import PdiSidebar from "../components/PdiSidebar";
import MacroproyectoModal from "../components/MacroproyectoModal";
import ProyectoModal from "../components/ProyectoModal";
import AccionModal from "../components/AccionModal";
import IndicadorModal from "../components/IndicadorModal";
import { usePdiConfig } from "../hooks/usePdiConfig";
import { getWeightedContribution as getWeightedProgress, formatNumeroEs } from "../avance-utils";

const ANIO_ACTUAL = String(new Date().getFullYear());
// Ancho fijo de cada tarjeta de año en las secciones de distribución
// presupuestal/ejecución, para que al filtrar a un solo año la tarjeta
// no se estire a lo ancho de toda la fila.
const YEAR_BOX_WIDTH = 360;

interface CorteVigente {
  _id: string;
  nombre: string;
  fecha_inicio: string | null;
  fecha_fin: string | null;
}

function getEvaluacionesPendientesAccion(indicadores: Indicador[]) {
  return indicadores.flatMap((ind) =>
    (ind.periodos ?? [])
      .filter((p) => (p.estado_reporte ?? "") === "Enviado" || (p.estado_reporte ?? "") === "Aprobado")
      .map((p) => ({
        indicadorId: ind._id,
        indicadorCodigo: ind.codigo,
        corte: p.periodo,
        tipo: (p.estado_reporte ?? "") === "Aprobado" ? "planeacion" : "lider",
      }))
  );
}

// Reportes devueltos (por el líder o Planeación) aún sin corregir. Se consultan una
// sola vez y se comparten entre todas las tarjetas (cache de 30 s).
let devueltosCache: { ts: number; promise: Promise<ReporteDevuelto[]> } | null = null;

function useReportesDevueltos() {
  const [devueltos, setDevueltos] = useState<ReporteDevuelto[]>([]);
  useEffect(() => {
    if (!devueltosCache || Date.now() - devueltosCache.ts > 30000) {
      devueltosCache = {
        ts: Date.now(),
        promise: axios.get<ReporteDevuelto[]>(PDI_ROUTES.formularioRespuestasDevueltas())
          .then((r) => r.data ?? [])
          .catch(() => []),
      };
    }
    let activo = true;
    devueltosCache.promise.then((data) => { if (activo) setDevueltos(data); });
    return () => { activo = false; };
  }, []);
  return devueltos;
}

function getDevueltosDeIndicadores(devueltos: ReporteDevuelto[], indicadores: Indicador[]) {
  const ids = new Set(indicadores.map((ind) => ind._id));
  return devueltos
    .filter((item) => ids.has(getIndicadorIdDevuelto(item)))
    .map((item) => ({
      indicadorId: getIndicadorIdDevuelto(item),
      indicadorCodigo: (typeof item.indicador_id === "object" ? item.indicador_id?.codigo : "") ?? "",
      corte: item.corte ?? "",
      quien: item.devolucion.nivel_label,
      motivo: getMotivoDevolucion(item),
    }));
}

function pluralizeCount(count: number, singular: string, plural: string) {
  return count === 1 ? singular : plural;
}

function formatCortesPendientes(items: Array<{ corte: string }>) {
  const cortes = Array.from(new Set(items.map((item) => item.corte).filter(Boolean)));
  if (cortes.length === 0) return "";
  const visibles = cortes.slice(0, 3).join(", ");
  return cortes.length > 3 ? `${visibles} +${cortes.length - 3}` : visibles;
}

function formatIndicadoresPendientes(items: Array<{ indicadorCodigo: string }>) {
  const codigos = Array.from(new Set(items.map((item) => item.indicadorCodigo).filter(Boolean)));
  if (codigos.length === 0) return "";
  const visibles = codigos.slice(0, 3).join(", ");
  return codigos.length > 3 ? `${visibles} +${codigos.length - 3}` : visibles;
}

const formatCOP = (value: number) =>
  new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(value);

interface PresupuestoAnioSheet {
  gasto: number;
  inversion: number;
  total: number;
}

interface PresupuestoSheetRow {
  accionEstrategica?: string;
  presupuestoGasto?: number;
  presupuestoInversion?: number;
  presupuesto?: number;
  ejecutadoGasto?: number;
  ejecutadoInversion?: number;
  ejecutado?: number;
  presupuestoPorAnio?: Record<string, PresupuestoAnioSheet>;
}

// Empareja el codigo de la accion (ej. "M1-P1-A1") con el texto de la
// columna "Accion estrategica" de la hoja de Google Sheets, que a veces usa
// la variante "M1-P1-AE1" — misma normalizacion que usa el backend
// (controllers/pdiPresupuesto.js normalizeActionCode) para poder comparar.
const normalizeAccionCode = (value?: string) =>
  String(value || "")
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, "")
    .trim()
    .replace(/-AE(\d+)$/i, "-A$1");

// Suma, para una accion puntual, las filas de la hoja "Proyecto 2026" cuya
// columna "Accion estrategica" corresponde a su codigo. Devuelve null si la
// accion no aparece en la hoja (para no pisar con ceros los años sin datos).
function mergePresupuestoPorAnio(
  acc: Record<string, PresupuestoAnioSheet>,
  incoming?: Record<string, PresupuestoAnioSheet>
) {
  if (!incoming) return acc;
  for (const [anio, valores] of Object.entries(incoming)) {
    const previo = acc[anio] ?? { gasto: 0, inversion: 0, total: 0 };
    acc[anio] = {
      gasto: previo.gasto + (Number(valores.gasto) || 0),
      inversion: previo.inversion + (Number(valores.inversion) || 0),
      total: previo.total + (Number(valores.total) || 0),
    };
  }
  return acc;
}

function sumPresupuestoRowsForAccion(rows: PresupuestoSheetRow[], codigoAccion?: string) {
  const target = normalizeAccionCode(codigoAccion);
  if (!target) return null;
  const matches = rows.filter((row) => normalizeAccionCode(row.accionEstrategica) === target);
  if (!matches.length) return null;
  return matches.reduce<{
    presupuestoGasto: number;
    presupuestoInversion: number;
    presupuesto: number;
    ejecutadoGasto: number;
    ejecutadoInversion: number;
    ejecutado: number;
    presupuestoPorAnio: Record<string, PresupuestoAnioSheet>;
  }>(
    (acc, row) => ({
      presupuestoGasto: acc.presupuestoGasto + (Number(row.presupuestoGasto) || 0),
      presupuestoInversion: acc.presupuestoInversion + (Number(row.presupuestoInversion) || 0),
      presupuesto: acc.presupuesto + (Number(row.presupuesto) || 0),
      ejecutadoGasto: acc.ejecutadoGasto + (Number(row.ejecutadoGasto) || 0),
      ejecutadoInversion: acc.ejecutadoInversion + (Number(row.ejecutadoInversion) || 0),
      ejecutado: acc.ejecutado + (Number(row.ejecutado) || 0),
      presupuestoPorAnio: mergePresupuestoPorAnio(acc.presupuestoPorAnio, row.presupuestoPorAnio),
    }),
    { presupuestoGasto: 0, presupuestoInversion: 0, presupuesto: 0, ejecutadoGasto: 0, ejecutadoInversion: 0, ejecutado: 0, presupuestoPorAnio: {} }
  );
}

const formatFecha = (value?: string | null) => {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat("es-CO", { day: "2-digit", month: "2-digit", year: "numeric" }).format(d);
};

const SEMAFORO_ICON: Record<string, React.ReactNode> = {
  verde:    <IconCheck size={13} />,
  amarillo: <IconAlertTriangle size={13} />,
  rojo:     <IconX size={13} />,
};

function indicadorUsaPorcentaje(ind: Indicador) {
  if (typeof ind.meta_final_2029 === "string" && ind.meta_final_2029.includes("%")) return true;
  return ind.periodos.some((p) => typeof p.meta === "string" && p.meta.includes("%"));
}
function getPeriodoActualIndicador(ind: Indicador) {
  const periodosOrdenados = [...(ind.periodos ?? [])].sort((a, b) => b.periodo.localeCompare(a.periodo));
  // Un periodo recien agregado guarda avance:0 por defecto aunque nadie lo
  // haya reportado (estado_reporte queda en "Borrador"): sin este filtro ese
  // 0 de relleno se confunde con el ultimo dato realmente reportado.
  const conDato = periodosOrdenados.find((p) =>
    p.avance != null && p.avance !== "" && p.estado_reporte && p.estado_reporte !== "Borrador"
  );
  const periodo = conDato ?? periodosOrdenados[0];
  if (!periodo) return { label: "Sin corte", value: "—" };
  const value = periodo.avance != null && periodo.avance !== ""
    ? (indicadorUsaPorcentaje(ind) ? `${formatNumeroEs(periodo.avance)}%` : formatNumeroEs(periodo.avance))
    : "—";
  return { label: periodo.periodo, value };
}

const SEMAFORO_COLOR: Record<string, string> = { verde: "green", amarillo: "yellow", rojo: "red" };
const SEMAFORO_LABEL: Record<string, string> = {
  verde: "En cumplimiento",
  amarillo: "Requiere atención",
  rojo: "Crítico",
};
const isAdmin = (role: string) => role === "Administrador";

function getSemaforoByAvance(avance: number) {
  if (avance >= 90) return "verde";
  if (avance >= 60) return "amarillo";
  return "rojo";
}

function getIndicadorAvanceMostrado(ind: Indicador) {
  return ind.avance_total_real ?? ind.avance;
}


function getIndicadorAvancePonderado(ind: Indicador) {
  return Math.min(Math.max(Number(ind.avance) || 0, 0), 100);
}

function clampProgress(avance: number) {
  return Math.min(Math.max(Number(avance) || 0, 0), 100);
}

function SemaforoBadge({ semaforo }: { semaforo: string }) {
  return (
    <Badge color={SEMAFORO_COLOR[semaforo]} variant="light" size="xs" radius="xl">
      {SEMAFORO_LABEL[semaforo]}
    </Badge>
  );
}

function AvanceBar({ avance, semaforo }: { avance: number; semaforo: string }) {
  return (
    <Group gap={8} align="center">
      <Progress value={clampProgress(avance)} color={SEMAFORO_COLOR[semaforo]} size="sm" radius="xl" style={{ flex: 1 }} />
      <Text size="xs" fw={700} w={36} ta="right">{formatNumeroEs(avance)}%</Text>
    </Group>
  );
}



function IndicadorCard({ ind, admin, anioMeta, onEdit, onDelete }: {
  ind: Indicador; admin: boolean;
  anioMeta: number;
  onEdit: (i: Indicador) => void;
  onDelete: (id: string) => void;
}) {
  const router = useRouter();
  const avance = getIndicadorAvanceMostrado(ind);
  const avanceBarra = Math.min(Math.max(Number(avance), 0), 100);

  const borderColor = admin
    ? (ind.periodos ?? []).some(p => p.estado_reporte === "Aprobado" || p.estado_reporte === "Validado")
      ? "#12b886"
      : (ind.periodos ?? []).some(p => p.estado_reporte === "Enviado")
        ? "#f59f00"
        : undefined
    : undefined;

  return (
    <Paper withBorder radius="xl" p="lg" shadow="xs"
      style={{ transition: "box-shadow .2s, transform .2s", ...(borderColor ? { borderColor, borderWidth: 2 } : {}) }}
      onMouseEnter={e => { (e.currentTarget as HTMLElement).style.transform = "translateY(-2px)"; (e.currentTarget as HTMLElement).style.boxShadow = "0 8px 32px rgba(0,0,0,0.10)"; }}
      onMouseLeave={e => { (e.currentTarget as HTMLElement).style.transform = ""; (e.currentTarget as HTMLElement).style.boxShadow = ""; }}
    >
      {/* Header */}
      <Group justify="space-between" align="flex-start" mb="xs">
        <div style={{ cursor: "pointer", flex: 1 }} onClick={() => router.push(`/pdi/indicadores/${ind._id}`)}>
          <Group gap={8} mb={4} align="center" wrap="wrap">
            <Text size="xl" fw={900} c="dark">{ind.codigo}</Text>
            <Badge color={SEMAFORO_COLOR[ind.semaforo]} variant="light" size="sm" radius="xl">
              {SEMAFORO_LABEL[ind.semaforo]}
            </Badge>
          </Group>
          <Text size="xl" style={{ lineHeight: 1.3 }}>{ind.nombre}</Text>
        </div>
        <Group gap={4}>
          {admin && <>
            <ActionIcon size="sm" variant="subtle" color="blue" onClick={(e) => { e.stopPropagation(); onEdit(ind); }}><IconEdit size={13} /></ActionIcon>
            <ActionIcon size="sm" variant="subtle" color="red" onClick={(e) => { e.stopPropagation(); onDelete(ind._id); }}><IconTrash size={13} /></ActionIcon>
          </>}
        </Group>
      </Group>

      {/* Pendientes de evaluación / validados (solo admin) */}
      {admin && (() => {
        const pendientes = (ind.periodos ?? []).filter(p =>
          p.estado_reporte === "Enviado" || p.estado_reporte === "Aprobado"
        );
        const validados = (ind.periodos ?? []).filter(p => p.estado_reporte === "Validado");
        if (pendientes.length === 0 && validados.length === 0) return null;
        return (
          <Group gap={4} mb="xs" wrap="wrap">
            {pendientes.map(p => (
              <Badge
                key={p.periodo}
                size="xs"
                color={p.estado_reporte === "Aprobado" ? "teal" : "yellow"}
                variant="filled"
                radius="xl"
                leftSection={<IconFlag size={9} />}
              >
                {p.estado_reporte === "Aprobado"
                  ? `Revisar · ${p.periodo}`
                  : `Pendiente evaluar · ${p.periodo}`}
              </Badge>
            ))}
            {validados.map(p => (
              <Badge
                key={p.periodo}
                size="xs"
                color="green"
                variant="filled"
                radius="xl"
                leftSection={<IconCheckbox size={9} />}
              >
                {`Revisado · ${p.periodo}`}
              </Badge>
            ))}
          </Group>
        );
      })()}

      {/* Avance grande + Meta */}
      <Group justify="space-between" align="flex-end" mb={6}>
        <Text size="2rem" fw={800} lh={1}>{formatNumeroEs(avanceBarra)}%</Text>
        {ind.meta_final_2029 != null && (
          <div style={{ textAlign: "right" }}>
            <Text size="lg" fw={700}>{formatNumeroEs(ind.meta_final_2029)}</Text>
            <Text size="xs" c="dimmed">Meta {anioMeta}</Text>
          </div>
        )}
      </Group>

      {/* Barra personalizada */}
      <Box mb={12}>
        <Box style={{ flex: 1, height: 10, borderRadius: 99, background: "var(--mantine-color-default-hover)", overflow: "hidden" }}>
          <Box style={{ height: "100%", width: `${avanceBarra}%`, background: avanceBarra >= 70 ? "#22c55e" : avanceBarra >= 40 ? "#f59e0b" : "#ef4444", borderRadius: 99, transition: "width .4s" }} />
        </Box>
      </Box>

      {/* Mini stats: Peso | % actual (periodo vigente) | Fórmula */}
      {(() => {
        const stats = [
          { label: "Peso", value: `${formatNumeroEs(ind.peso, 2, 2)}%` },
          getPeriodoActualIndicador(ind),
          ...(ind.formula ? [{ label: "Fórmula", value: ind.formula }] : []),
        ];
        return (
          <SimpleGrid cols={stats.length} mb="md">
            {stats.map(s => (
              <Box key={s.label} style={{ textAlign: "center", background: "var(--mantine-color-default-hover)", borderRadius: 12, padding: "8px 6px" }}>
                <Text fw={700} size={s.label === "Fórmula" ? "xs" : "sm"} lh={1.2} style={{ wordBreak: "break-word" }}>{s.value}</Text>
                <Text size="xs" c="dimmed" mt={2}>{s.label}</Text>
              </Box>
            ))}
          </SimpleGrid>
        );
      })()}

      {(ind.fecha_inicio || ind.fecha_fin) && (
        <Text size="xs" c="dimmed" mb="sm">
          Vigencia: <b>{formatFecha(ind.fecha_inicio) ?? "Sin inicio"}</b> a <b>{formatFecha(ind.fecha_fin) ?? "Sin fin"}</b>
        </Text>
      )}
      <Text size="xs" c="dimmed" mb="sm">
        Acción: <b>{typeof ind.accion_id === "string" ? ind.accion_id : ind.accion_id.nombre}</b>
      </Text>


      {/* Avance real por año: % contra la meta de ESE año (¿se cumplió lo
          prometido para esta fecha?) y, debajo, % contra la Meta final 2029
          (¿cuánto llevamos del objetivo final del PDI?). */}
      {ind.avances_por_anio && Object.keys(ind.avances_por_anio).length > 0 && (
        <Box mt="sm">
          <SimpleGrid cols={Object.keys(ind.avances_por_anio).length} spacing="xs" mb={8}>
            {Object.entries(ind.avances_por_anio)
              .sort(([a], [b]) => Number(a) - Number(b))
              .map(([anio, avanceAnio]) => {
                const pct = Math.min(Math.max(Number(avanceAnio), 0), 100);
                const pctFinalRaw = ind.avances_por_anio_vs_meta_final?.[anio];
                const pctFinal = pctFinalRaw != null ? Math.min(Math.max(Number(pctFinalRaw), 0), 100) : null;
                return (
                  <Box key={anio} style={{ textAlign: "center", background: "var(--mantine-color-violet-0, #f3f0ff)", borderRadius: 12, padding: "12px 6px" }}>
                    <Text size="xs" c="dimmed" mb={4}>{anio}</Text>
                    <Text fw={800} size="1.1rem" lh={1} c="violet">{formatNumeroEs(pct)}%</Text>
                    {pctFinal != null && (
                      <Text size="0.65rem" c="dimmed" mt={2}>vs {anioMeta}: {formatNumeroEs(pctFinal)}%</Text>
                    )}
                  </Box>
                );
              })}
          </SimpleGrid>
        </Box>
      )}
    </Paper>
  );
}

function AccionCard({ accion: accionInicial, admin, aniosPdi, onEdit, onDelete, onAvanceUpdate, onComputedProgress }: {
  accion: Accion; admin: boolean;
  aniosPdi: number[];
  onEdit: (a: Accion) => void;
  onDelete: (id: string) => void;
  onAvanceUpdate: () => void;
  onComputedProgress: (accionId: string, avance: number, semaforo: string) => void;
}) {
  const [accion, setAccion] = useState(accionInicial);
  const [indicadores, setIndicadores] = useState<Indicador[]>([]);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [open, setOpen] = useState(false);
  const [indModal, setIndModal] = useState(false);
  const [selectedInd, setSelectedInd] = useState<Indicador | null>(null);
  const [indicadoresCount, setIndicadoresCount] = useState<number | null>(null);
  const [indicadoresPrevio, setIndicadoresPrevio] = useState<Indicador[]>([]);
  const [presupuestoRows, setPresupuestoRows] = useState<PresupuestoSheetRow[]>([]);
  const [aniosFiltro, setAniosFiltro] = useState<string[]>(["todos"]);
  const devueltosTodos = useReportesDevueltos();

  useEffect(() => { setAccion(accionInicial); }, [accionInicial]);

  useEffect(() => {
    axios.get(PDI_ROUTES.indicadores(), { params: { accion_id: accionInicial._id } })
      .then(res => {
        setIndicadoresCount(res.data.length);
        setIndicadoresPrevio(res.data);
      })
      .catch(() => {});
  }, [accionInicial._id]);

  // Presupuesto/ejecucion real del año vigente y presupuesto (gasto/inversion/
  // total) de 2027-2029, ambos leidos de la hoja "Proyecto 2026" en Google
  // Sheets (ver controllers/pdiPresupuesto.js). La ejecucion de 2027-2029
  // sigue viniendo de la asignacion manual del formulario hasta que se
  // agregue esa lectura a la hoja.
  useEffect(() => {
    axios.get(PDI_ROUTES.presupuestoData())
      .then((res) => setPresupuestoRows(res.data?.rows ?? []))
      .catch(() => {});
  }, []);

  const presupuestoReal = useMemo(
    () => sumPresupuestoRowsForAccion(presupuestoRows, accion.codigo),
    [presupuestoRows, accion.codigo]
  );

  // Años configurados para la acción (para el selector de filtro).
  const aniosDisponibles = useMemo(
    () => Object.keys(accion.presupuesto_por_anio ?? {}).sort(),
    [accion.presupuesto_por_anio]
  );
  const mostrandoTodosLosAnios = aniosFiltro.includes("todos");
  const toggleAnioFiltro = (anio: string) => {
    if (anio === "todos") {
      setAniosFiltro(["todos"]);
      return;
    }

    if (mostrandoTodosLosAnios) {
      setAniosFiltro([anio]);
      return;
    }

    if (aniosFiltro.includes(anio)) {
      const restantes = aniosFiltro.filter((value) => value !== anio);
      setAniosFiltro(restantes.length > 0 ? restantes : ["todos"]);
      return;
    }

    const nuevosAnios = [...aniosFiltro, anio].sort();
    setAniosFiltro(nuevosAnios.length > 3 ? ["todos"] : nuevosAnios);
  };
  const aniosFiltroLabel = mostrandoTodosLosAnios
    ? "Todos los años"
    : aniosFiltro.join(", ");

  const pendientesBadges = getEvaluacionesPendientesAccion(
    loaded ? indicadores : indicadoresPrevio
  );
  const devueltosAccion = getDevueltosDeIndicadores(devueltosTodos, loaded ? indicadores : indicadoresPrevio);

  const cargar = async () => {
    if (loaded) {
      setOpen((value) => !value);
      return;
    }

    setLoading(true);
    try {
      const res = await axios.get(PDI_ROUTES.indicadores(), { params: { accion_id: accion._id } });
      setIndicadores(res.data);
      setLoaded(true);
      setOpen(true);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  const refrescarAccion = async () => {
    try {
      const res = await axios.get(PDI_ROUTES.accion(accion._id));
      setAccion(res.data);
      onAvanceUpdate();
    } catch (e) {
      console.error(e);
    }
  };

  const handleDeleteInd = (id: string) => {
    modals.openConfirmModal({
      title: "Eliminar indicador",
      children: <Text size="sm">¿Seguro que deseas eliminar este indicador?</Text>,
      labels: { confirm: "Eliminar", cancel: "Cancelar" },
      confirmProps: { color: "red" },
      onConfirm: async () => {
        try {
          await axios.delete(PDI_ROUTES.indicador(id));
          setIndicadores((prev) => prev.filter((i) => i._id !== id));
          showNotification({ title: "Eliminado", message: "Indicador eliminado", color: "teal" });
          await refrescarAccion();
        } catch {
          showNotification({ title: "Error", message: "No se pudo eliminar", color: "red" });
        }
      },
    });
  };

  const toggleIndicadores = () => {
    void cargar();
  };
  const avanceAccion = indicadores.length
    ? getWeightedProgress(indicadores, (ind) => getIndicadorAvancePonderado(ind))
    : accion.avance;
  const semaforoAccion = getSemaforoByAvance(avanceAccion);

  useEffect(() => {
    onComputedProgress(accion._id, avanceAccion, semaforoAccion);
  }, [accion._id, avanceAccion, semaforoAccion, onComputedProgress]);

  return (
    <Paper
      withBorder
      radius="xl"
      p="lg"
      shadow="xs"
      style={{
        background: open
          ? "linear-gradient(180deg, rgba(251,146,60,0.06), transparent 38%)"
          : "var(--mantine-color-body)",
        transition: "box-shadow .2s, transform .2s",
      }}
      onMouseEnter={e => { (e.currentTarget as HTMLElement).style.transform = "translateY(-2px)"; (e.currentTarget as HTMLElement).style.boxShadow = "0 8px 28px rgba(251,146,60,0.15)"; }}
      onMouseLeave={e => { (e.currentTarget as HTMLElement).style.transform = ""; (e.currentTarget as HTMLElement).style.boxShadow = ""; }}
    >
      <Group justify="space-between" align="flex-start" mb="md" wrap="wrap">
        <div style={{ cursor: "pointer", flex: 1 }} onClick={toggleIndicadores}>
          <Group gap={8} mb={4} align="center" wrap="wrap">
            <Text size="xl" fw={900} c="dark">{accion.codigo}</Text>
            <SemaforoBadge semaforo={semaforoAccion} />
          </Group>
          <Text size="xl" lh={1.35}>{accion.nombre}</Text>
          {(pendientesBadges.length > 0 || devueltosAccion.length > 0) && (
            <Group gap={4} mt={8} wrap="wrap">
              {devueltosAccion.map((r) => (
                <Badge
                  key={`dev-${r.indicadorId}-${r.corte}`}
                  size="sm"
                  color="red"
                  variant="light"
                  radius="xl"
                  leftSection={<IconFlag size={10} />}
                  title={`Motivo: ${r.motivo}`}
                >
                  {`Devuelto · ${r.indicadorCodigo} · ${r.corte}`}
                </Badge>
              ))}
              {pendientesBadges.map((r) => (
                <Badge
                  key={`${r.indicadorId}-${r.corte}`}
                  size="sm"
                  color={r.tipo === "planeacion" ? "teal" : "yellow"}
                  variant="filled"
                  radius="xl"
                  leftSection={<IconFlag size={10} />}
                >
                  {r.tipo === "planeacion"
                    ? `Revisar Planeación · ${r.indicadorCodigo} · ${r.corte}`
                    : `Pendiente líder · ${r.indicadorCodigo} · ${r.corte}`}
                </Badge>
              ))}
            </Group>
          )}
        </div>

        <Group gap={6}>
          {admin && (
            <Button size="xs" variant="light" color="violet" leftSection={<IconPlus size={12} />}
              onClick={(e) => { e.stopPropagation(); setSelectedInd(null); setIndModal(true); }}>
              Nuevo indicador
            </Button>
          )}
          {admin && <>
            <ActionIcon size="sm" variant="subtle" color="blue" onClick={(e) => { e.stopPropagation(); onEdit(accion); }}><IconEdit size={14} /></ActionIcon>
            <ActionIcon size="sm" variant="subtle" color="red" onClick={(e) => { e.stopPropagation(); onDelete(accion._id); }}><IconTrash size={14} /></ActionIcon>
          </>}
        </Group>
      </Group>

      {/* Cajas de stats */}
      <SimpleGrid cols={{ base: 2, sm: 6 }} spacing="sm" mb="md">
        {[
          { label: "Avance",     value: `${formatNumeroEs(avanceAccion)}%`,                                                    color: undefined },
          { label: "Peso",       value: `${formatNumeroEs(accion.peso, 2, 2)}%`,                                               color: undefined },
          { label: "Indicadores",value: loaded ? indicadores.length : (indicadoresCount ?? "—"),                               color: undefined },
          { label: "Gasto",      value: Number(accion.gasto) > 0 ? formatCOP(Number(accion.gasto)) : "$ 0",                   color: "#2563eb" },
          { label: "Inversión",  value: Number(accion.inversion) > 0 ? formatCOP(Number(accion.inversion)) : "$ 0",           color: "#7c3aed" },
          { label: "Ejecutado",  value: Number(accion.presupuesto_ejecutado) > 0 ? formatCOP(Number(accion.presupuesto_ejecutado)) : "$ 0", color: "#0d9488" },
        ].map((item) => (
          <Box key={item.label} style={{ textAlign: "center", background: "var(--mantine-color-default-hover)", borderRadius: 14, padding: "10px 6px" }}>
            <Text fw={800} size="lg" lh={1} style={item.color ? { color: item.color } : undefined}>{item.value}</Text>
            <Text size="xs" c="dimmed" mt={4}>{item.label}</Text>
          </Box>
        ))}
      </SimpleGrid>

      {/* Barra de avance */}
      <Box mb="sm">
        <Group justify="space-between" mb={6}>
          <Text size="xs" c="dimmed">Avance de la acción a 2029</Text>
          <Text size="xs" fw={700}>{avanceAccion}%</Text>
        </Group>
        <Progress value={Math.min(Math.max(avanceAccion, 0), 100)} color={semaforoAccion === "verde" ? "green" : semaforoAccion === "amarillo" ? "yellow" : "red"} size="md" radius="xl" />
      </Box>

      {aniosDisponibles.length > 0 && (
        <Group justify="flex-end" mb="xs">
          <Stack gap={3} style={{ width: 280 }}>
            <Text size="xs" fw={500}>Años</Text>
            <Menu closeOnItemClick={false} width={280} position="bottom-end">
              <Menu.Target>
                <Button
                  size="xs"
                  variant="default"
                  rightSection={<IconChevronDown size={14} />}
                  justify="space-between"
                  fullWidth
                >
                  {aniosFiltroLabel}
                </Button>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Item
                  onClick={() => toggleAnioFiltro("todos")}
                  leftSection={<Checkbox checked={mostrandoTodosLosAnios} readOnly size="xs" />}
                >
                  Todos los años
                </Menu.Item>
                <Menu.Divider />
                {aniosDisponibles.map((anio) => (
                  <Menu.Item
                    key={anio}
                    onClick={() => toggleAnioFiltro(anio)}
                    leftSection={(
                      <Checkbox
                        checked={!mostrandoTodosLosAnios && aniosFiltro.includes(anio)}
                        readOnly
                        size="xs"
                      />
                    )}
                  >
                    {anio}
                  </Menu.Item>
                ))}
              </Menu.Dropdown>
            </Menu>
          </Stack>
        </Group>
      )}

      {/* Distribución presupuestal por año */}
      {(() => {
        const ppa  = accion.presupuesto_por_anio ?? {};
        const notasPorAnio = accion.notas_presupuesto_por_anio ?? {};
        const anios = Object.keys(ppa).sort().filter((anio) =>
          mostrandoTodosLosAnios || aniosFiltro.includes(anio)
        );
        if (!anios.length) return null;

        const totalPres      = Number(accion.presupuesto) || 1;
        const gastoRatio     = Math.max(Number(accion.gasto) || 0, 0) / totalPres;
        const inversionRatio = Math.max(Number(accion.inversion) || 0, 0) / totalPres;

        const mostrandoTodos = mostrandoTodosLosAnios;
        const boxStyleFiltrado = mostrandoTodos ? {} : { flex: `0 1 ${YEAR_BOX_WIDTH}px`, minWidth: 180, maxWidth: YEAR_BOX_WIDTH };

        const items = anios.map(anio => {
                const usaReal      = anio === ANIO_ACTUAL && !!presupuestoReal;
                // Años futuros (2027-2029): la hoja "Proyecto 2026" ya trae
                // columnas propias de Presupuesto Gasto/Inversion/Total por
                // año — se usan tal cual en vez de estimar con un ratio.
                const anioSheet    = !usaReal ? presupuestoReal?.presupuestoPorAnio?.[anio] : undefined;
                const asignado      = usaReal ? presupuestoReal!.presupuesto : anioSheet ? anioSheet.total : Number(ppa[anio] ?? 0);
                const gastoAnio     = usaReal ? presupuestoReal!.presupuestoGasto : anioSheet ? anioSheet.gasto : Math.round(asignado * gastoRatio);
                const inversionAnio = usaReal ? presupuestoReal!.presupuestoInversion : anioSheet ? anioSheet.inversion : Math.round(asignado * inversionRatio);
                const notas = (notasPorAnio[anio] ?? []).filter(Boolean);
                const contenido = (
                  <Box key={anio} style={{ background: "var(--mantine-color-default-hover)", borderRadius: 14, padding: mostrandoTodos ? "12px 10px" : "22px 20px", cursor: notas.length ? "help" : undefined, ...boxStyleFiltrado }}>
                    <Group gap={4} mb={mostrandoTodos ? 6 : 12} wrap="nowrap">
                      <Text size={mostrandoTodos ? "sm" : "xl"} fw={800}>{anio}</Text>
                      {notas.length > 0 && <IconNotes size={mostrandoTodos ? 13 : 18} color="var(--mantine-color-violet-6)" />}
                    </Group>
                    <Group justify="space-between" align="flex-start" gap={2}>
                      <div>
                        <Text size={mostrandoTodos ? "xs" : "sm"} c="dimmed" lh={1}>Gasto</Text>
                        <Text size={mostrandoTodos ? "xs" : "md"} fw={700} style={{ color: "#2563eb" }}>{formatCOP(gastoAnio)}</Text>
                      </div>
                      <div style={{ textAlign: "center" }}>
                        <Text size={mostrandoTodos ? "xs" : "sm"} c="dimmed" lh={1}>Inversión</Text>
                        <Text size={mostrandoTodos ? "xs" : "md"} fw={700} style={{ color: "#7c3aed" }}>{formatCOP(inversionAnio)}</Text>
                      </div>
                      <div style={{ textAlign: "right" }}>
                        <Text size={mostrandoTodos ? "xs" : "sm"} c="dimmed" lh={1}>Total</Text>
                        <Text size={mostrandoTodos ? "xs" : "md"} fw={700} c="dimmed">{formatCOP(asignado)}</Text>
                      </div>
                    </Group>
                  </Box>
                );
                if (!notas.length) return contenido;
                return (
                  <HoverCard key={anio} width={260} shadow="md" withArrow openDelay={150} closeDelay={100}>
                    <HoverCard.Target>{contenido}</HoverCard.Target>
                    <HoverCard.Dropdown>
                      <Text size="xs" fw={700} mb={4}>¿A dónde va dirigido el presupuesto {anio}?</Text>
                      <Stack gap={2}>
                        {notas.map((nota, i) => (
                          <Text key={i} size="xs" c="dimmed">• {nota}</Text>
                        ))}
                      </Stack>
                    </HoverCard.Dropdown>
                  </HoverCard>
                );
        });

        return (
          <Box mb="sm">
            <Text size="xs" fw={700} mb={8}>Presupuesto</Text>
            {mostrandoTodos ? (
              <SimpleGrid cols={{ base: 2, sm: anios.length }} spacing="sm">{items}</SimpleGrid>
            ) : (
              <Group justify="center" gap="sm">{items}</Group>
            )}
          </Box>
        );
      })()}

      {/* Distribución ejecución por año */}
      {(() => {
        const ppa  = accion.presupuesto_por_anio ?? {};
        const epaRaw = accion.presupuesto_ejecutado_por_anio ?? {};
        const totalEjecutado = Number(accion.presupuesto_ejecutado) || 0;
        // Si todos los valores por año son 0 pero hay ejecutado total, asignarlo al año vigente
        const epaAllZero = Object.values(epaRaw).every((v) => Number(v) === 0);
        const epa: Record<string, number> = epaAllZero && totalEjecutado > 0
          ? { ...epaRaw, [String(new Date().getFullYear())]: totalEjecutado }
          : epaRaw;
        // Usar los mismos años que el presupuestal para mostrar consistencia
        const anios = (Object.keys(ppa).length ? Object.keys(ppa) : Object.keys(epa))
          .sort()
          .filter((anio) => mostrandoTodosLosAnios || aniosFiltro.includes(anio));
        if (!anios.length) return null;

        const gastoEjec      = Math.max(Number(accion.gasto) || 0, 0);
        const inversionEjec  = Math.max(Number(accion.inversion) || 0, 0);
        const totalEjecBase  = gastoEjec + inversionEjec || Number(accion.presupuesto_ejecutado) || 1;
        const gastoRatio     = gastoEjec / totalEjecBase;
        const inversionRatio = inversionEjec / totalEjecBase;

        const mostrandoTodos = mostrandoTodosLosAnios;
        const boxStyleFiltrado = mostrandoTodos ? {} : { flex: `0 1 ${YEAR_BOX_WIDTH}px`, minWidth: 180, maxWidth: YEAR_BOX_WIDTH };

        const items = anios.map(anio => {
                const usaReal          = anio === ANIO_ACTUAL && !!presupuestoReal;
                const asignado         = usaReal ? presupuestoReal!.presupuesto : Number(ppa[anio] ?? 0);
                const ejecutado        = usaReal ? presupuestoReal!.ejecutado : Number(epa[anio] ?? 0);
                const gastoCausado     = usaReal ? presupuestoReal!.ejecutadoGasto : Math.round(ejecutado * gastoRatio);
                const inversionCausado = usaReal ? presupuestoReal!.ejecutadoInversion : Math.round(ejecutado * inversionRatio);
                const pct = asignado > 0 ? Math.min(Math.round((ejecutado / asignado) * 100), 100) : 0;
                const barColor = pct >= 90 ? "#22c55e" : pct >= 50 ? "#f59e0b" : "#3b82f6";
                return (
                  <Box key={anio} style={{ background: "var(--mantine-color-default-hover)", borderRadius: 14, padding: mostrandoTodos ? "12px 10px" : "22px 20px", ...boxStyleFiltrado }}>
                    <Group justify="space-between" align="center" mb={mostrandoTodos ? 6 : 12}>
                      <Text size={mostrandoTodos ? "sm" : "xl"} fw={800}>{anio}</Text>
                      <Text size={mostrandoTodos ? "lg" : "1.75rem"} fw={900} style={{ color: barColor }} lh={1}>{pct}%</Text>
                    </Group>
                    <Box style={{ height: mostrandoTodos ? 6 : 10, borderRadius: 99, background: "rgba(0,0,0,0.08)", overflow: "hidden", marginBottom: mostrandoTodos ? 8 : 14 }}>
                      <Box style={{ height: "100%", width: `${pct}%`, background: barColor, borderRadius: 99, transition: "width .4s" }} />
                    </Box>
                    <Group justify="space-between" align="flex-start" gap={2}>
                      <div>
                        <Text size={mostrandoTodos ? "xs" : "sm"} c="dimmed" lh={1}>Gasto</Text>
                        <Text size={mostrandoTodos ? "xs" : "md"} fw={700} c="teal">{formatCOP(gastoCausado)}</Text>
                      </div>
                      <div style={{ textAlign: "center" }}>
                        <Text size={mostrandoTodos ? "xs" : "sm"} c="dimmed" lh={1}>Inversión</Text>
                        <Text size={mostrandoTodos ? "xs" : "md"} fw={700} c="teal">{formatCOP(inversionCausado)}</Text>
                      </div>
                      <div style={{ textAlign: "right" }}>
                        <Text size={mostrandoTodos ? "xs" : "sm"} c="dimmed" lh={1}>Total</Text>
                        <Text size={mostrandoTodos ? "xs" : "md"} fw={700} c="dimmed">{formatCOP(ejecutado)}</Text>
                      </div>
                    </Group>
                  </Box>
                );
        });

        return (
          <Box mb="sm">
            <Text size="xs" fw={700} mb={8}>Distribución ejecución por año</Text>
            {mostrandoTodos ? (
              <SimpleGrid cols={{ base: 2, sm: anios.length }} spacing="sm">{items}</SimpleGrid>
            ) : (
              <Group justify="center" gap="sm">{items}</Group>
            )}
          </Box>
        );
      })()}

      {open && (
        <>
          <Text size="sm" fw={900} my="md" style={{ background: "linear-gradient(90deg, #7c3aed, #a78bfa)", WebkitBackgroundClip: "text", WebkitTextFillColor: "transparent", backgroundClip: "text" }}>
            Indicadores de resultado
          </Text>
          {loading ? (
            <Center py="sm"><Loader size="sm" /></Center>
          ) : indicadores.length === 0 ? (
            <Paper
              withBorder
              radius="lg"
              p="xl"
              style={{ borderStyle: "dashed", background: "var(--mantine-color-default-hover)" }}
            >
              <Stack align="center" gap={6}>
                <ThemeIcon size={40} radius="xl" color="violet" variant="light">
                  <IconTarget size={18} />
                </ThemeIcon>
                <Text fw={600}>Sin indicadores registrados</Text>
                <Text size="sm" c="dimmed" ta="center">
                  Agrega indicadores para hacer seguimiento a esta acción estratégica.
                </Text>
                {admin && (
                  <Button
                    size="sm"
                    variant="light"
                    color="violet"
                    leftSection={<IconPlus size={14} />}
                    onClick={() => { setSelectedInd(null); setIndModal(true); }}
                  >
                    Crear indicador
                  </Button>
                )}
              </Stack>
            </Paper>
          ) : (
            <SimpleGrid cols={(() => { const n = indicadores.length; return n <= 3 ? n : n % 3 === 0 ? 3 : 2; })()} spacing="md">
              {indicadores.map((ind) => (
                <IndicadorCard
                  key={ind._id}
                  ind={ind}
                  admin={admin}
                  anioMeta={aniosPdi.length ? aniosPdi[aniosPdi.length - 1] : new Date().getFullYear()}
                  onEdit={(i) => { setSelectedInd(i); setIndModal(true); }}
                  onDelete={handleDeleteInd}
                />
              ))}
            </SimpleGrid>
          )}
        </>
      )}

      <IndicadorModal
        opened={indModal}
        onClose={() => setIndModal(false)}
        selected={selectedInd}
        defaultAccionId={accion._id}
        onSaved={async (doc) => {
          setIndicadores((prev) => selectedInd
            ? prev.map((i) => i._id === doc._id ? doc : i)
            : [...prev, doc]
          );
          await refrescarAccion();
        }}
      />
    </Paper>
  );
}

function ProyectoSeccion({ proyecto: proyectoInicial, admin, aniosPdi, avanceProyectoAnio, onEdit, onDelete, onAvanceUpdate, onComputedProgress }: {
  proyecto: Proyecto; admin: boolean;
  // Avance del año en curso calculado en el backend (calcularAvanceVigencia),
  // igual que en la memoria técnica de la vigencia.
  avanceProyectoAnio: number;
  aniosPdi: number[];
  onEdit: (p: Proyecto) => void;
  onDelete: (id: string) => void;
  onAvanceUpdate: () => void;
  onComputedProgress: (proyectoId: string, avance: number, semaforo: string) => void;
}) {
  const [proyecto, setProyecto] = useState(proyectoInicial);
  const [acciones, setAcciones] = useState<Accion[]>([]);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [open, setOpen] = useState(false);
  const [accionModal, setAccionModal] = useState(false);
  const [selectedAccion, setSelectedAccion] = useState<Accion | null>(null);
  const [accionesCount, setAccionesCount] = useState<number | null>(null);
  const [pendientesProyecto, setPendientesProyecto] = useState<ReturnType<typeof getEvaluacionesPendientesAccion>>([]);
  const devueltosTodos = useReportesDevueltos();
  const [indicadoresProyecto, setIndicadoresProyecto] = useState<Indicador[]>([]);

  useEffect(() => { setProyecto(proyectoInicial); }, [proyectoInicial]);

  const fetchIndicadoresProyecto = useCallback(async (accionesBase: Accion[]) => {
    const indicadoresPorAccion = await Promise.all(
      accionesBase.map(async (accionItem) => {
        try {
          const res = await axios.get(PDI_ROUTES.indicadores(), { params: { accion_id: accionItem._id } });
          return res.data as Indicador[];
        } catch {
          return [] as Indicador[];
        }
      })
    );
    return indicadoresPorAccion.flat();
  }, []);

  useEffect(() => {
    axios.get(PDI_ROUTES.acciones(), { params: { proyecto_id: proyectoInicial._id } })
      .then(async (res) => {
        const accionesBase = res.data as Accion[];
        setAccionesCount(accionesBase.length);
        const indicadoresProyecto = await fetchIndicadoresProyecto(accionesBase);
        setPendientesProyecto(getEvaluacionesPendientesAccion(indicadoresProyecto));
        setIndicadoresProyecto(indicadoresProyecto);
      })
      .catch(() => {});
  }, [fetchIndicadoresProyecto, proyectoInicial._id]);

  const hydrateAcciones = async (accionesBase: Accion[]) => {
    const indicadoresProyecto: Indicador[] = [];
    const accionesConIndicadores = await Promise.all(
      accionesBase.map(async (accionItem) => {
        try {
          const res = await axios.get(PDI_ROUTES.indicadores(), { params: { accion_id: accionItem._id } });
          const indicadoresAccion = res.data as Indicador[];
          indicadoresProyecto.push(...indicadoresAccion);
          if (!indicadoresAccion.length) return accionItem;

          const avance = getWeightedProgress(indicadoresAccion, (ind) => getIndicadorAvancePonderado(ind));
          return {
            ...accionItem,
            avance,
            semaforo: getSemaforoByAvance(avance) as any,
          };
        } catch {
          return accionItem;
        }
      })
    );

    setPendientesProyecto(getEvaluacionesPendientesAccion(indicadoresProyecto));
    setIndicadoresProyecto(indicadoresProyecto);
    return accionesConIndicadores;
  };

  useEffect(() => {
    if (loaded) return;
    if (!open) return;
    setLoading(true);
    axios.get(PDI_ROUTES.acciones(), { params: { proyecto_id: proyecto._id } })
      .then(async (res) => {
        const accionesHydrated = await hydrateAcciones(res.data);
        setAcciones(accionesHydrated);
        setLoaded(true);
      })
      .catch((e) => console.error(e))
      .finally(() => setLoading(false));
  }, [loaded, open, proyecto._id]);

  const refrescarProyecto = async () => {
    try {
      const [resProyecto, resAcciones] = await Promise.all([
        axios.get(PDI_ROUTES.proyecto(proyecto._id)),
        axios.get(PDI_ROUTES.acciones(), { params: { proyecto_id: proyecto._id } }),
      ]);
      setProyecto(resProyecto.data);
      setAcciones(await hydrateAcciones(resAcciones.data));
      onAvanceUpdate();
    } catch (e) {
      console.error(e);
    }
  };

  const handleDeleteAccion = (id: string) => {
    modals.openConfirmModal({
      title: "Eliminar acción estratégica",
      children: <Text size="sm">¿Seguro que deseas eliminar esta acción?</Text>,
      labels: { confirm: "Eliminar", cancel: "Cancelar" },
      confirmProps: { color: "red" },
      onConfirm: async () => {
        try {
          await axios.delete(PDI_ROUTES.accion(id));
          setAcciones((prev) => prev.filter((a) => a._id !== id));
          showNotification({ title: "Eliminada", message: "Acción eliminada", color: "teal" });
          await refrescarProyecto();
        } catch {
          showNotification({ title: "Error", message: "No se pudo eliminar", color: "red" });
        }
      },
    });
  };

  const handleComputedAccionProgress = useCallback((accionId: string, avance: number, semaforo: string) => {
    setAcciones((prev) => {
      let changed = false;
      const next = prev.map((item) => {
        if (item._id !== accionId) return item;
        if (Number(item.avance) === avance && item.semaforo === semaforo) return item;
        changed = true;
        return { ...item, avance, semaforo: semaforo as any };
      });
      return changed ? next : prev;
    });
  }, []);

  const avanceProyecto = acciones.length
    ? getWeightedProgress(acciones, (accion) => Number(accion.avance) || 0)
    : proyecto.avance;
  const semaforoProyectoAnio = getSemaforoByAvance(avanceProyectoAnio);
  const presupuestoProyecto = Number(proyecto.presupuesto || 0);
  const presupuestoEjecutadoProyecto = Number(proyecto.presupuesto_ejecutado || 0);
  const semaforoProyecto = getSemaforoByAvance(avanceProyecto);
  const estadoProyectoColorReal = semaforoProyecto === "verde"
    ? "green"
    : semaforoProyecto === "amarillo"
    ? "yellow"
    : "red";
  const estadoProyectoAnioColorReal = semaforoProyectoAnio === "verde"
    ? "green"
    : semaforoProyectoAnio === "amarillo"
    ? "yellow"
    : "red";
  const pendientesLiderProyecto = pendientesProyecto.filter((item) => item.tipo === "lider");
  const devueltosProyecto = getDevueltosDeIndicadores(devueltosTodos, indicadoresProyecto);
  const pendientesPlaneacionProyecto = pendientesProyecto.filter((item) => item.tipo === "planeacion");

  useEffect(() => {
    onComputedProgress(proyecto._id, avanceProyecto, semaforoProyecto);
  }, [proyecto._id, avanceProyecto, semaforoProyecto, onComputedProgress]);

  return (
    <Paper withBorder radius="xl" p="lg" shadow="sm" mb="lg"
      style={{ background: "linear-gradient(180deg, rgba(124,58,237,0.04) 0%, rgba(255,255,255,0.96) 28%)", transition: "box-shadow .2s, transform .2s" }}
      onMouseEnter={e => { (e.currentTarget as HTMLElement).style.transform = "translateY(-2px)"; (e.currentTarget as HTMLElement).style.boxShadow = "0 10px 32px rgba(124,58,237,0.12)"; }}
      onMouseLeave={e => { (e.currentTarget as HTMLElement).style.transform = ""; (e.currentTarget as HTMLElement).style.boxShadow = ""; }}
    >
      {/* Header del proyecto */}
      <Group justify="space-between" align="flex-start" mb="md" wrap="wrap">
        <div style={{ cursor: "pointer", flex: 1 }} onClick={() => setOpen(v => !v)}>
          <Group gap={8} mb={4} align="center" wrap="wrap">
            <Text size="xxl" fw={800} c="dimmed">{proyecto.codigo}</Text>
            <Badge color={estadoProyectoColorReal} variant="light" radius="xl">
              {semaforoProyecto === "verde" ? "En cumplimiento" : semaforoProyecto === "amarillo" ? "En riesgo" : "Crítico"}
            </Badge>
          </Group>
          <Title order={4}>{proyecto.nombre}</Title>
          {Array.isArray(proyecto.responsables) && proyecto.responsables.length > 0 ? (
            <Text size="sm" c="dimmed" mt={2}>
              {proyecto.responsables.length > 1 ? "Responsables: " : "Responsable: "}
              <b>{proyecto.responsables.map((r) => r.nombre).join(", ")}</b>
            </Text>
          ) : proyecto.responsable && (
            <Text size="sm" c="dimmed" mt={2}>Responsable: <b>{proyecto.responsable}</b></Text>
          )}
          {proyecto.descripcion && (
            <Text size="sm" c="dimmed" mt={2}>Propósito: {proyecto.descripcion}</Text>
          )}
          {(pendientesProyecto.length > 0 || devueltosProyecto.length > 0) && (
            <Group gap={6} mt={10} wrap="wrap">
              {devueltosProyecto.length > 0 && (
                <Badge
                  color="red"
                  variant="light"
                  radius="xl"
                  size="sm"
                  leftSection={<IconFlag size={10} />}
                  title={devueltosProyecto.map((d) => `${d.indicadorCodigo} (${d.corte}) — ${d.quien}: ${d.motivo}`).join("\n")}
                >
                  Devuelto {devueltosProyecto.length} {pluralizeCount(devueltosProyecto.length, "reporte", "reportes")}
                  {formatIndicadoresPendientes(devueltosProyecto) ? ` · ${formatIndicadoresPendientes(devueltosProyecto)}` : ""}
                  {formatCortesPendientes(devueltosProyecto) ? ` · ${formatCortesPendientes(devueltosProyecto)}` : ""}
                </Badge>
              )}
              {pendientesLiderProyecto.length > 0 && (
                <Badge color="yellow" variant="filled" radius="xl" size="sm" leftSection={<IconFlag size={10} />}>
                  Pendiente líder {pendientesLiderProyecto.length} {pluralizeCount(pendientesLiderProyecto.length, "reporte", "reportes")}
                  {formatIndicadoresPendientes(pendientesLiderProyecto) ? ` · ${formatIndicadoresPendientes(pendientesLiderProyecto)}` : ""}
                  {formatCortesPendientes(pendientesLiderProyecto) ? ` · ${formatCortesPendientes(pendientesLiderProyecto)}` : ""}
                </Badge>
              )}
              {pendientesPlaneacionProyecto.length > 0 && (
                <Badge color="teal" variant="filled" radius="xl" size="sm" leftSection={<IconFlag size={10} />}>
                  Revisar Planeación {pendientesPlaneacionProyecto.length} {pluralizeCount(pendientesPlaneacionProyecto.length, "reporte", "reportes")}
                  {formatIndicadoresPendientes(pendientesPlaneacionProyecto) ? ` · ${formatIndicadoresPendientes(pendientesPlaneacionProyecto)}` : ""}
                  {formatCortesPendientes(pendientesPlaneacionProyecto) ? ` · ${formatCortesPendientes(pendientesPlaneacionProyecto)}` : ""}
                </Badge>
              )}
            </Group>
          )}
        </div>

        <Group gap={8}>
          {admin && (
            <Button size="sm" variant="light" color="orange" leftSection={<IconPlus size={14} />}
              onClick={() => { setSelectedAccion(null); setAccionModal(true); }}>
              Nueva acción
            </Button>
          )}
          {admin && <>
            <ActionIcon size="lg" variant="subtle" color="blue" onClick={() => onEdit(proyecto)}><IconEdit size={18} /></ActionIcon>
            <ActionIcon size="lg" variant="subtle" color="red" onClick={() => onDelete(proyecto._id)}><IconTrash size={18} /></ActionIcon>
          </>}
          <ActionIcon variant="subtle" color="blue" onClick={() => setOpen(v => !v)}>
            <IconChevronRight size={18} style={{ transform: open ? "rotate(90deg)" : "rotate(0deg)", transition: "transform .2s" }} />
          </ActionIcon>
        </Group>
      </Group>

      {/* Cajas de stats */}
      <SimpleGrid cols={{ base: 2, sm: 5 }} spacing="sm" mb="md">
        {[
          { label: "Avance", value: `${formatNumeroEs(avanceProyecto)}%` },
          { label: "Peso", value: `${formatNumeroEs(proyecto.peso, 2, 2)}%` },
          { label: "Acciones", value: loaded ? acciones.length : (accionesCount ?? "—") },
          { label: "Presupuesto", value: formatCOP(presupuestoProyecto) },
          { label: "Ejecutado", value: presupuestoEjecutadoProyecto > 0 ? formatCOP(presupuestoEjecutadoProyecto) : "$ 0" },
        ].map((item) => (
          <Box key={item.label} style={{ textAlign: "center", background: "rgba(255,255,255,0.82)", border: "1px solid rgba(124,58,237,0.08)", borderRadius: 16, padding: "12px 8px" }}>
            <Text fw={800} size="1.1rem" lh={1}>{item.value}</Text>
            <Text size="xs" c="dimmed" mt={4}>{item.label}</Text>
          </Box>
        ))}
      </SimpleGrid>

      {/* Barra de avance — hacia la Meta final 2029 */}
      <Box mb="sm">
        <Group justify="space-between" mb={6}>
          <Text size="xs" c="dimmed">Avance del proyecto 2029</Text>
          <Text size="xs" fw={700}>{avanceProyecto}%</Text>
        </Group>
        <Progress value={Math.min(Math.max(avanceProyecto, 0), 100)} color={estadoProyectoColorReal} size="md" radius="xl" />
      </Box>

      {/* Barra de avance — frente a la meta del año en curso */}
      <Box mb="md">
        <Group justify="space-between" mb={6}>
          <Text size="xs" c="dimmed">Avance año {ANIO_ACTUAL}</Text>
          <Text size="xs" fw={700}>{formatNumeroEs(avanceProyectoAnio, 2, 2)}%</Text>
        </Group>
        <Progress value={Math.min(Math.max(avanceProyectoAnio, 0), 100)} color={estadoProyectoAnioColorReal} size="md" radius="xl" />
      </Box>

      {open && (
        <>
          <Group justify="space-between" align="center" mb="md">
            <div>
              <Text fw={700} style={{ background: "linear-gradient(90deg, #f97316, #f59e0b)", WebkitBackgroundClip: "text", WebkitTextFillColor: "transparent", backgroundClip: "text" }}>
                Acciones estratégicas
              </Text>
            </div>
            {acciones.length > 0 && (
              <Badge variant="outline" color="orange" radius="xl">
                {acciones.length} accion{acciones.length !== 1 ? "es" : ""}
              </Badge>
            )}
          </Group>

          {loading ? (
            <Center py="lg"><Loader size="sm" /></Center>
          ) : acciones.length === 0 ? (
            <Paper
              withBorder
              radius="lg"
              p="xl"
              style={{ borderStyle: "dashed", background: "var(--mantine-color-default-hover)" }}
            >
              <Stack align="center" gap={6}>
                <ThemeIcon size={44} radius="xl" color="orange" variant="light">
                  <IconBulb size={20} />
                </ThemeIcon>
                <Text fw={600}>Este proyecto aún no tiene acciones</Text>
                <Text size="sm" c="dimmed" ta="center">
                  Crea la primera acción estratégica para organizar responsables, seguimiento e indicadores.
                </Text>
                {admin && (
                  <Button
                    size="sm"
                    color="orange"
                    leftSection={<IconPlus size={14} />}
                    onClick={() => { setSelectedAccion(null); setAccionModal(true); }}
                  >
                    Crear primera acción
                  </Button>
                )}
              </Stack>
            </Paper>
          ) : (
            <Stack gap="md">
              {acciones.map((accion) => (
                <AccionCard
                  key={accion._id}
                  accion={accion}
                  admin={admin}
                  aniosPdi={aniosPdi}
                  onEdit={(item) => { setSelectedAccion(item); setAccionModal(true); }}
                  onDelete={handleDeleteAccion}
                  onAvanceUpdate={refrescarProyecto}
                  onComputedProgress={handleComputedAccionProgress}
                />
              ))}
            </Stack>
          )}
        </>
      )}

      <AccionModal
        opened={accionModal}
        onClose={() => setAccionModal(false)}
        selected={selectedAccion}
        defaultProyectoId={proyecto._id}
        onSaved={async (doc) => {
          setAcciones((prev) => selectedAccion
            ? prev.map((a) => a._id === doc._id ? doc : a)
            : [...prev, doc]
          );
          await refrescarProyecto();
        }}
      />
    </Paper>
  );
}

export default function MacroproyectoDetallePage() {
  const router = useRouter();
  const params = useParams();
  const macroId = params?.macroId as string;
  const { userRole } = useRole();
  const { config } = usePdiConfig();
  const { canManage } = useViewPermission(userRole === "Responsable" ? "pdiResponsable" : "pdi");
  const admin = isAdmin(userRole) && canManage;

  const [macro, setMacro] = useState<Macroproyecto | null>(null);
  const [proyectos, setProyectos] = useState<Proyecto[]>([]);
  const [macros, setMacros] = useState<Macroproyecto[]>([]);
  const [loading, setLoading] = useState(true);
  const [macroModal, setMacroModal] = useState(false);
  const [proyectoModal, setProyectoModal] = useState(false);
  const [selectedProyecto, setSelectedProyecto] = useState<Proyecto | null>(null);
  const [avanceAnioPorProyecto, setAvanceAnioPorProyecto] = useState<Record<string, number>>({});

  const cargarAvanceAnioProyectos = () =>
    axios.get<DashboardResumen>(PDI_ROUTES.dashboardResumen(ANIO_ACTUAL))
      .then(({ data }) => setAvanceAnioPorProyecto(data?.avance_anio_por_proyecto ?? {}))
      .catch((e) => console.error(e));

  useEffect(() => {
    if (!macroId) return;
    cargarAvanceAnioProyectos();
    Promise.all([
      axios.get(PDI_ROUTES.macroproyecto(macroId)),
      axios.get(PDI_ROUTES.proyectos(), { params: { macroproyecto_id: macroId } }),
      axios.get(PDI_ROUTES.macroproyectos()),
    ])
      .then(([resMacro, resProyectos, resMacros]) => {
        setMacro(resMacro.data);
        setProyectos(resProyectos.data);
        setMacros(resMacros.data);
      })
      .catch((e) => console.error(e))
      .finally(() => setLoading(false));
  }, [macroId]);

  const refrescarMacro = async () => {
    cargarAvanceAnioProyectos();
    try {
      const [resMacro, resProyectos] = await Promise.all([
        axios.get(PDI_ROUTES.macroproyecto(macroId)),
        axios.get(PDI_ROUTES.proyectos(), { params: { macroproyecto_id: macroId } }),
      ]);
      setMacro(resMacro.data);
      setProyectos(resProyectos.data);
    } catch (e) {
      console.error(e);
    }
  };

  const handleDeleteProyecto = (id: string) => {
    modals.openConfirmModal({
      title: "Eliminar proyecto",
      children: <Text size="sm">¿Seguro que deseas eliminar este proyecto?</Text>,
      labels: { confirm: "Eliminar", cancel: "Cancelar" },
      confirmProps: { color: "red" },
      onConfirm: async () => {
        try {
          await axios.delete(PDI_ROUTES.proyecto(id));
          setProyectos((prev) => prev.filter((p) => p._id !== id));
          showNotification({ title: "Eliminado", message: "Proyecto eliminado", color: "teal" });
          await refrescarMacro();
        } catch {
          showNotification({ title: "Error", message: "No se pudo eliminar", color: "red" });
        }
      },
    });
  };

  const avanceMacro = macro
    ? macro.avance
    : 0;
  const semaforoMacro = macro?.semaforo ?? getSemaforoByAvance(avanceMacro);
  const presupuestoMacro = Number(macro?.presupuesto) || 0;
  const presupuestoEjecutadoMacro = Number(macro?.presupuesto_ejecutado) || 0;

  return (
    <div style={{ display: "flex", minHeight: "100vh" }}>
      <PdiSidebar />
      <div style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0, overflow: "hidden" }}>
        <div
          style={{
            padding: "20px 28px",
            borderBottom: "1px solid var(--mantine-color-default-border)",
            background: "var(--mantine-color-body)",
            flexShrink: 0,
          }}
        >
          {loading || !macro ? (
            <Group gap={10}>
              <ActionIcon variant="subtle" onClick={() => router.push("/pdi")}><IconArrowLeft size={18} /></ActionIcon>
              <Loader size="sm" />
            </Group>
          ) : (
            <Group justify="space-between" align="center" wrap="wrap">
              <Group gap={12}>
                <ActionIcon variant="subtle" onClick={() => router.push("/pdi")}><IconArrowLeft size={18} /></ActionIcon>
                <ThemeIcon size={46} radius="xl" color="violet" variant="light">
                  <IconChartBarPopular size={22} />
                </ThemeIcon>
                <div>
                  <Group gap={8} wrap="wrap">
                    <Title order={3}>{macro.nombre}</Title>
                    <Badge color={SEMAFORO_COLOR[semaforoMacro]} variant="light" radius="xl">
                      {SEMAFORO_LABEL[semaforoMacro]}
                    </Badge>
                  </Group>
                  <Group gap={12} mt={4} wrap="wrap">
                    <Text size="sm" c="dimmed">Código: <b>{macro.codigo}</b></Text>
                    <Text size="sm" c="dimmed">Peso: <b>{formatNumeroEs(macro.peso)}%</b></Text>
                    {macro.lideres && macro.lideres.length > 0 ? (
                      <Text size="sm" c="dimmed">
                        Líderes: <b>{macro.lideres.map((l: any) => l.nombre || l).join(', ')}</b>
                      </Text>
                    ) : macro.lider && (
                      <Text size="sm" c="dimmed">Líder: <b>{macro.lider}</b></Text>
                    )}
                    {presupuestoMacro > 0 && (
                      <Text size="sm" c="dimmed">
                        Presupuesto: <b>{formatCOP(presupuestoMacro)}</b>
                        {presupuestoEjecutadoMacro > 0 && (
                          <> · Ejecutado: <b>{formatCOP(presupuestoEjecutadoMacro)}</b></>
                        )}
                      </Text>
                    )}
                    <Group gap={8}>
                      <Text size="sm" c="dimmed">Avance global</Text>
                      <Box style={{ width: 120 }}>
                        <AvanceBar avance={avanceMacro} semaforo={semaforoMacro} />
                      </Box>
                    </Group>
                  </Group>
                </div>
              </Group>

              <Group gap={8} style={{ marginLeft: "auto" }}>
                {admin && (
                  <>
                    <Button
                      size="sm"
                      variant="light"
                      color="violet"
                      leftSection={<IconEdit size={14} />}
                      onClick={() => setMacroModal(true)}
                    >
                      Editar macro
                    </Button>
                    <Button
                      size="sm"
                      color="blue"
                      leftSection={<IconPlus size={14} />}
                      onClick={() => { setSelectedProyecto(null); setProyectoModal(true); }}
                    >
                      Nuevo proyecto
                    </Button>
                  </>
                )}
                <Badge variant="outline" color="violet" radius="xl" size="lg">
                  {proyectos.length} proyecto{proyectos.length !== 1 ? "s" : ""}
                </Badge>
              </Group>
            </Group>
          )}
        </div>

        <div style={{ flex: 1, overflowY: "auto", padding: "28px" }}>
          {loading ? (
            <Center style={{ height: "100%" }}><Loader /></Center>
          ) : proyectos.length === 0 ? (
            <Center style={{ height: "60vh" }}>
              <Paper withBorder radius="xl" p="xl" shadow="sm" maw={520}>
                <Stack align="center" gap="xs">
                  <ThemeIcon size={56} radius="xl" color="blue" variant="light">
                    <IconFolderOpen size={28} />
                  </ThemeIcon>
                  <Text fw={700} size="lg">Sin proyectos registrados</Text>
                  <Text size="sm" c="dimmed" ta="center">
                    Crea el primer proyecto de este macroproyecto para empezar a organizar acciones e indicadores.
                  </Text>
                  {admin && (
                    <Button
                      leftSection={<IconPlus size={14} />}
                      color="blue"
                      mt="sm"
                      onClick={() => { setSelectedProyecto(null); setProyectoModal(true); }}
                    >
                      Nuevo proyecto
                    </Button>
                  )}
                </Stack>
              </Paper>
            </Center>
          ) : (
            <Stack gap="xl">
              {proyectos.map((proyecto) => (
                <ProyectoSeccion
                  key={proyecto._id}
                  proyecto={proyecto}
                  admin={admin}
                  aniosPdi={config.anios}
                  avanceProyectoAnio={avanceAnioPorProyecto[proyecto._id] ?? 0}
                  onEdit={(item) => { setSelectedProyecto(item); setProyectoModal(true); }}
                  onDelete={handleDeleteProyecto}
                  onAvanceUpdate={refrescarMacro}
                  onComputedProgress={() => {}}
                />
              ))}
            </Stack>
          )}
        </div>
      </div>

      {macro && (
        <MacroproyectoModal
          opened={macroModal}
          onClose={() => setMacroModal(false)}
          selected={macro}
          onSaved={(doc) => { setMacro(doc); setMacroModal(false); }}
        />
      )}

      <ProyectoModal
        opened={proyectoModal}
        onClose={() => setProyectoModal(false)}
        selected={selectedProyecto}
        macroproyectos={macros}
        defaultMacroId={macroId}
        onSaved={async (doc) => {
          setProyectos((prev) => selectedProyecto
            ? prev.map((p) => p._id === doc._id ? doc : p)
            : [...prev, doc]
          );
          await refrescarMacro();
        }}
      />
    </div>
  );
}
