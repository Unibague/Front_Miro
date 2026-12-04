"use client";

import { useState, useEffect, useRef, useMemo } from "react";
import {
  Container, Title, Text, Paper, Group, Badge, Button, Stack,
  Loader, Center, Progress, ThemeIcon, ActionIcon, Box, SimpleGrid,
  Divider, TextInput, Modal, Tabs, Select, MultiSelect, Textarea, FileButton, Collapse, Skeleton,
  HoverCard,
} from "@mantine/core";
import {
  IconArrowLeft, IconTarget,
  IconEdit, IconChevronDown, IconChevronRight, IconChevronUp, IconCircleCheck,
  IconCheck, IconX,
  IconListCheck, IconTrendingUp, IconFlag, IconFileTypePdf, IconGitPullRequest,
  IconForms, IconUpload, IconTrash, IconExternalLink, IconShieldCheck,
  IconFileWord, IconBrandGoogleDrive, IconReportAnalytics, IconNotes,
} from "@tabler/icons-react";
import { showNotification } from "@mantine/notifications";
import axios from "axios";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { useRole } from "@/app/context/RoleContext";
import { PDI_ROUTES } from "../api";
import type { Indicador, Periodo, Accion, Proyecto, SolicitudCambio, TipoCambio, TipoEntidad, EstadoCambio, RespuestaFormulario as RespuestaFormularioAval } from "../types";
import dynamic from "next/dynamic";
import { usePdiConfig } from "../hooks/usePdiConfig";
import PdiSidebar from "../components/PdiSidebar";
import { usePdiManagePermission } from "@/app/hooks/usePdiManagePermission";
import { usePdiAccess } from "@/app/hooks/usePdiAccess";
import { getWeightedContribution as getWeightedProgress, formatNumeroEs } from "../avance-utils";
import { usePersistentSearch } from "@/app/hooks/usePersistentSearch";

const EvidenciasPanel = dynamic(() => import("../components/EvidenciasPanel"), { ssr: false });

interface CorteVigente {
  _id: string;
  nombre: string;
  fecha_inicio: string | null;
  fecha_fin: string | null;
}

// ── Interfaces para informes del líder ───────────────────────────────────────
interface IndicadorInforme { _id: string; codigo: string; nombre: string; avance: number; responsable: string; }
interface AccionInforme    { _id: string; codigo: string; nombre: string; avance: number; responsable: string; indicadores: IndicadorInforme[]; }
interface ProyectoInforme  { _id: string; codigo: string; nombre: string; avance: number; responsable: string; responsables?: Array<{ nombre: string; email: string }>; informe_drive_web_view_link: string | null; acciones: AccionInforme[]; }
interface MacroInforme     { _id: string; codigo: string; nombre: string; avance: number; lider: string; informe_drive_web_view_link: string | null; proyectos: ProyectoInforme[]; }

interface AccionResponsableView {
  accion: Accion;
  indicadores: Indicador[];
}

interface ProyectoResponsableView {
  proyecto: Proyecto;
  acciones: AccionResponsableView[];
}

interface CambioEntityContext {
  id: string;
  tipo: TipoEntidad;
  codigo: string;
  nombre: string;
  valorPresupuesto?: number;
  metasPeriodo?: Array<{
    value: string;
    label: string;
    periodo: string;
    metaActual: string;
    indicadorId: string;
    indicadorCodigo: string;
    indicadorNombre: string;
    fechaInicio: string | null;
    fechaFin: string | null;
  }>;
}

function matchesUserResponsable(email: string, fullName: string, responsable?: string, responsableEmail?: string) {
  if (responsableEmail?.toLowerCase().trim() === email) return true;
  if (fullName && responsable?.toLowerCase().trim() === fullName) return true;
  if (responsable?.toLowerCase().trim() === email) return true;
  return false;
}

// Un proyecto puede tener varios responsables (proyecto.responsables[]); si no tiene, cae al legacy responsable/responsable_email
function proyectoTieneResponsable(
  proyecto: { responsables?: Array<{ nombre: string; email: string }>; responsable?: string; responsable_email?: string } | null | undefined,
  email: string,
  fullName: string
) {
  if (Array.isArray(proyecto?.responsables) && proyecto.responsables.length > 0) {
    return proyecto.responsables.some(
      (r) => matchesUserResponsable(email, fullName, r.nombre) || r.email?.toLowerCase().trim() === email
    );
  }
  return matchesUserResponsable(email, fullName, proyecto?.responsable, proyecto?.responsable_email);
}

// Una Acción Estratégica puede tener varios responsables propios (accion.responsables[]);
// si no tiene, cae al legacy responsable/responsable_email de la acción.
function accionTieneResponsablePropio(
  accion: { responsables?: Array<{ nombre: string; email: string }>; responsable?: string; responsable_email?: string } | null | undefined,
  email: string,
  fullName: string
) {
  if (Array.isArray(accion?.responsables) && accion.responsables.length > 0) {
    return accion.responsables.some(
      (r) => matchesUserResponsable(email, fullName, r.nombre) || r.email?.toLowerCase().trim() === email
    );
  }
  return matchesUserResponsable(email, fullName, accion?.responsable, accion?.responsable_email);
}

function accionTieneResponsablesAsignados(
  accion: { responsables?: Array<{ nombre: string; email: string }>; responsable?: string; responsable_email?: string } | null | undefined
) {
  if (Array.isArray(accion?.responsables) && accion.responsables.length > 0) return true;
  return Boolean(accion?.responsable_email || accion?.responsable);
}

// Quién puede REPORTAR una acción: sus propios responsables; si la acción todavía no
// tiene responsables asignados, se usa como respaldo el responsable del proyecto
// (para no bloquear el reporte mientras un admin no asigne un líder de acción).
function puedeReportarAccion(
  accion: { responsables?: Array<{ nombre: string; email: string }>; responsable?: string; responsable_email?: string } | null | undefined,
  proyecto: { responsables?: Array<{ nombre: string; email: string }>; responsable?: string; responsable_email?: string } | null | undefined,
  email: string,
  fullName: string
) {
  if (accionTieneResponsablesAsignados(accion)) {
    return accionTieneResponsablePropio(accion, email, fullName);
  }
  return proyectoTieneResponsable(proyecto, email, fullName);
}

function getAccionId(indicador: Indicador) {
  return typeof indicador.accion_id === "string" ? indicador.accion_id : indicador.accion_id?._id;
}

function sortByCodigo<T extends { codigo: string }>(a: T, b: T) {
  return a.codigo.localeCompare(b.codigo, undefined, { numeric: true, sensitivity: "base" });
}

function esPeriodoEditable(periodo: string, cortesVigentes: CorteVigente[]): boolean {
  return cortesVigentes.some(c => c.nombre === periodo);
}

function getReportesPendientesAccion(indicadores: Indicador[], cortesVigentes: CorteVigente[]) {
  const estadosReportados = new Set(["Enviado", "Aprobado", "Validado"]);

  return indicadores.flatMap((indicador) =>
    (indicador.periodos ?? [])
      .filter((periodo) =>
        esPeriodoEditable(periodo.periodo, cortesVigentes) &&
        !estadosReportados.has(periodo.estado_reporte ?? "Borrador")
      )
      .map((periodo) => ({
        indicadorId: indicador._id,
        indicadorCodigo: indicador.codigo,
        indicadorNombre: indicador.nombre,
        corte: periodo.periodo,
        estado: periodo.estado_reporte ?? "Borrador",
      }))
  );
}

// Indicadores que YA se reportaron en un periodo de reporte abierto (el que
// les tocaba): enviados (en revisión) o ya aprobados.
function getReportesRealizadosAccion(indicadores: Indicador[], cortesVigentes: CorteVigente[]) {
  return indicadores.flatMap((indicador) =>
    (indicador.periodos ?? [])
      .filter((periodo) =>
        esPeriodoEditable(periodo.periodo, cortesVigentes) &&
        ["Enviado", "Aprobado", "Validado"].includes(periodo.estado_reporte ?? "")
      )
      .map((periodo) => ({
        indicadorId: indicador._id,
        indicadorCodigo: indicador.codigo,
        corte: periodo.periodo,
        estado: periodo.estado_reporte === "Enviado" ? "En revisión" : "Aprobado",
      }))
  );
}

function getEvaluacionesPendientesAccion(indicadores: Indicador[]) {
  return indicadores.flatMap((ind) =>
    (ind.periodos ?? [])
      .filter((p) => (p.estado_reporte ?? "") === "Enviado")
      .map((p) => ({
        indicadorId: ind._id,
        indicadorCodigo: ind.codigo,
        corte: p.periodo,
      }))
  );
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

const SEMAFORO_COLOR: Record<string, string> = { verde: "green", amarillo: "yellow", rojo: "red" };
const SEMAFORO_LABEL: Record<string, string> = {
  verde: "En cumplimiento", amarillo: "Requiere atención", rojo: "Crítico",
};
const TIPO_CAMBIO_LABEL: Record<"meta" | "presupuesto", string> = {
  meta: "Meta por periodo",
  presupuesto: "Presupuesto",
};
const ESTADO_CAMBIO_COLOR: Record<EstadoCambio, string> = {
  Pendiente: "gray",
  "En Revisión": "blue",
  Aprobado: "teal",
  Rechazado: "red",
};
const formatAnioRange = (anioInicio?: number, anioFin?: number) =>
  anioInicio && anioFin ? `${anioInicio} - ${anioFin}` : "Sin rango definido";
const formatCOP = (value?: number) =>
  new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(value ?? 0);

const ANIO_ACTUAL = String(new Date().getFullYear());

interface PresupuestoSheetRow {
  accionEstrategica?: string;
  presupuestoGasto?: number;
  presupuestoInversion?: number;
  presupuesto?: number;
  ejecutadoGasto?: number;
  ejecutadoInversion?: number;
  ejecutado?: number;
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
  }>(
    (acc, row) => ({
      presupuestoGasto: acc.presupuestoGasto + (Number(row.presupuestoGasto) || 0),
      presupuestoInversion: acc.presupuestoInversion + (Number(row.presupuestoInversion) || 0),
      presupuesto: acc.presupuesto + (Number(row.presupuesto) || 0),
      ejecutadoGasto: acc.ejecutadoGasto + (Number(row.ejecutadoGasto) || 0),
      ejecutadoInversion: acc.ejecutadoInversion + (Number(row.ejecutadoInversion) || 0),
      ejecutado: acc.ejecutado + (Number(row.ejecutado) || 0),
    }),
    { presupuestoGasto: 0, presupuestoInversion: 0, presupuesto: 0, ejecutadoGasto: 0, ejecutadoInversion: 0, ejecutado: 0 }
  );
}
const formatFecha = (value?: string | null) => {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("es-CO", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(date);
};

const formatFechaInput = (value?: string | null) => {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toISOString().slice(0, 10);
};

function getIndicadorAvanceMostrado(ind: Indicador) {
  return ind.avance_total_real ?? ind.avance;
}

function getIndicadorAvancePonderado(ind: Indicador) {
  return Math.min(Math.max(Number(ind.avance) || 0, 0), 100);
}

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

function formatPeriodoAvance(ind: Indicador, avance: Periodo["avance"]) {
  if (avance == null) return "—";
  return indicadorUsaPorcentaje(ind) ? `${formatNumeroEs(avance)}%` : formatNumeroEs(avance);
}

function getProgressColor(avance: number) {
  if (avance >= 90) return "green";
  if (avance >= 60) return "orange";
  return "red";
}

function getPeriodoSugeridoParaEvaluacion(indicador: Indicador) {
  const periodosOrdenados = [...(indicador.periodos ?? [])].sort((a, b) => b.periodo.localeCompare(a.periodo));

  const conReporte = periodosOrdenados.find((p) =>
    p.estado_reporte !== "Borrador" ||
    Boolean(p.fecha_envio) ||
    Boolean(String(p.reportado_por ?? "").trim()) ||
    p.avance != null
  );

  return conReporte?.periodo ?? periodosOrdenados[0]?.periodo ?? "";
}

function getSemaforoByAvance(avance: number) {
  if (avance >= 90) return "verde";
  if (avance >= 60) return "amarillo";
  return "rojo";
}

// ── Panel de formularios del indicador ───────────────────────────────────
interface CampoFormulario {
  _id: string;
  etiqueta: string;
  tipo: "texto_largo" | "archivo_pdf";
  requerido: boolean;
  descripcion: string;
}
interface FormularioPDI {
  _id: string;
  nombre: string;
  descripcion: string;
  alcance?: "indicador" | "general";
  indicador_id?: { _id: string; codigo: string; nombre: string } | null;
  campos: CampoFormulario[];
}
interface RespuestaCampo {
  campo_id: string;
  etiqueta: string;
  tipo: string;
  valor_texto: string;
  nombre_original: string;
  filename: string;
  url: string;
}
interface RespuestaFormulario {
  _id: string;
  formulario_id: string;
  indicador_id?: string;
  respondido_por: string;
  corte: string;
  respuestas: RespuestaCampo[];
  estado: "Borrador" | "Enviado";
  fecha_envio?: string | null;
}

function FormulariosIndicadorPanel({ indicadorId, email, corteActivo }: {
  indicadorId: string;
  email: string;
  corteActivo: string;
}) {
  const [formularios, setFormularios] = useState<FormularioPDI[]>([]);
  const [respuestas, setRespuestas] = useState<Record<string, RespuestaFormulario | null>>({});
  const [textos, setTextos] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<Record<string, boolean>>({});
  const [uploading, setUploading] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setLoading(true);
    axios.get(PDI_ROUTES.formularios(), { params: { indicador_id: indicadorId } })
      .then(async r => {
        const forms: FormularioPDI[] = r.data.filter((f: any) => f.activo);
        setFormularios(forms);
        // Cargar respuestas existentes para cada formulario
        const respMap: Record<string, RespuestaFormulario | null> = {};
        const textMap: Record<string, string> = {};
        await Promise.all(forms.map(async f => {
          try {
            const res = await axios.get(PDI_ROUTES.formularioRespuestas(f._id), {
              params: { respondido_por: email, corte: corteActivo, indicador_id: indicadorId },
            });
            const resp: RespuestaFormulario | null = res.data[0] ?? null;
            respMap[f._id] = resp;
            if (resp) {
              resp.respuestas.forEach(r => {
                if (r.tipo === "texto_largo") textMap[`${f._id}-${r.campo_id}`] = r.valor_texto;
              });
            }
          } catch { respMap[f._id] = null; }
        }));
        setRespuestas(respMap);
        setTextos(textMap);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [indicadorId, email, corteActivo]);

  const getTexto = (formId: string, campoId: string) => textos[`${formId}-${campoId}`] ?? "";
  const setTexto = (formId: string, campoId: string, val: string) =>
    setTextos(prev => ({ ...prev, [`${formId}-${campoId}`]: val }));

  const getRespuestaCampo = (formId: string, campoId: string): RespuestaCampo | undefined =>
    respuestas[formId]?.respuestas.find(r => r.campo_id === campoId);

  const handleGuardar = async (form: FormularioPDI, enviar = false) => {
    setSaving(prev => ({ ...prev, [form._id]: true }));
    try {
      const respuestasPayload = form.campos.map(c => ({
        campo_id: c._id,
        etiqueta: c.etiqueta,
        tipo: c.tipo,
        valor_texto: c.tipo === "texto_largo" ? (getTexto(form._id, c._id) ?? "") : "",
        nombre_original: getRespuestaCampo(form._id, c._id)?.nombre_original ?? "",
        filename: getRespuestaCampo(form._id, c._id)?.filename ?? "",
        url: getRespuestaCampo(form._id, c._id)?.url ?? "",
      }));
      const res = await axios.post(PDI_ROUTES.formularioRespuestas(form._id), {
        respondido_por: email,
        corte: corteActivo,
        indicador_id: indicadorId,
        respuestas: respuestasPayload,
        estado: enviar ? "Enviado" : "Borrador",
      });
      setRespuestas(prev => ({ ...prev, [form._id]: res.data }));
      showNotification({ title: enviar ? "Enviado" : "Guardado", message: enviar ? "Formulario enviado" : "Borrador guardado", color: "teal" });
    } catch {
      showNotification({ title: "Error", message: "No se pudo guardar", color: "red" });
    } finally {
      setSaving(prev => ({ ...prev, [form._id]: false }));
    }
  };

  const handleUploadPDF = async (form: FormularioPDI, campo: CampoFormulario, file: File | null) => {
    if (!file) return;
    // Primero asegurar que existe la respuesta
    let respActual = respuestas[form._id];
    if (!respActual) {
      try {
        const res = await axios.post(PDI_ROUTES.formularioRespuestas(form._id), {
          respondido_por: email, corte: corteActivo, indicador_id: indicadorId,
          respuestas: form.campos.map(c => ({
            campo_id: c._id, etiqueta: c.etiqueta, tipo: c.tipo,
            valor_texto: "", nombre_original: "", filename: "", url: "",
          })),
          estado: "Borrador",
        });
        respActual = res.data;
        setRespuestas(prev => ({ ...prev, [form._id]: res.data }));
      } catch { return; }
    }
    setUploading(prev => ({ ...prev, [`${form._id}-${campo._id}`]: true }));
    try {
      const fd = new FormData();
      fd.append("archivo", file);
      const res = await axios.post(
        PDI_ROUTES.formularioArchivo(form._id, respActual!._id, campo._id),
        fd, { headers: { "Content-Type": "multipart/form-data" } }
      );
      // Actualizar respuesta 
      setRespuestas(prev => {
        const r = prev[form._id];
        if (!r) return prev;
        const idx = r.respuestas.findIndex(rr => rr.campo_id === campo._id);
        const updated = [...r.respuestas];
        if (idx >= 0) {
          updated[idx] = { ...updated[idx], ...res.data };
        } else {
          updated.push({ campo_id: campo._id, etiqueta: campo.etiqueta, tipo: campo.tipo, valor_texto: "", ...res.data });
        }
        return { ...prev, [form._id]: { ...r, respuestas: updated } };
      });
      showNotification({ title: "Subido", message: "Archivo PDF subido correctamente", color: "teal" });
    } catch {
      showNotification({ title: "Error", message: "No se pudo subir el archivo", color: "red" });
    } finally {
      setUploading(prev => ({ ...prev, [`${form._id}-${campo._id}`]: false }));
    }
  };

  const handleDeletePDF = async (form: FormularioPDI, campo: CampoFormulario) => {
    const resp = respuestas[form._id];
    if (!resp) return;
    try {
      await axios.delete(PDI_ROUTES.formularioArchivo(form._id, resp._id, campo._id));
      setRespuestas(prev => {
        const r = prev[form._id];
        if (!r) return prev;
        return {
          ...prev,
          [form._id]: {
            ...r,
            respuestas: r.respuestas.map(rr =>
              rr.campo_id === campo._id
                ? { ...rr, filename: "", nombre_original: "", url: "" }
                : rr
            ),
          },
        };
      });
      showNotification({ title: "Eliminado", message: "Archivo eliminado", color: "teal" });
    } catch {
      showNotification({ title: "Error", message: "No se pudo eliminar", color: "red" });
    }
  };

  if (loading) return <Center py="md"><Loader size="sm" /></Center>;

  if (formularios.length === 0) return (
    <Paper withBorder radius="lg" p="lg">
      <Center>
        <Stack align="center" gap="xs">
          <ThemeIcon size={44} radius="xl" color="teal" variant="light"><IconForms size={22} /></ThemeIcon>
          <Text fw={600} size="sm">Sin formularios asignados</Text>
          <Text size="xs" c="dimmed" ta="center">El administrador aún no ha creado formularios para este indicador</Text>
        </Stack>
      </Center>
    </Paper>
  );

  return (
    <Stack gap="md">
      {formularios.map(form => {
        const resp = respuestas[form._id];
        const enviado = resp?.estado === "Enviado";
        return (
          <Paper key={form._id} withBorder radius="xl" p="lg"
            style={{ borderLeft: `4px solid ${enviado ? "#0d9488" : "#7c3aed"}` }}>
            <Group justify="space-between" mb={8}>
              <Group gap={8}>
                <ThemeIcon size={28} radius="xl" color={enviado ? "teal" : "violet"} variant="light">
                  <IconForms size={14} />
                </ThemeIcon>
                <div>
                  <Text fw={700} size="sm">{form.nombre}</Text>
                  {form.descripcion && <Text size="xs" c="dimmed">{form.descripcion}</Text>}
                  {form.alcance === "general" && (
                    <Badge size="xs" color="blue" variant="light" mt={4}>Formulario general</Badge>
                  )}
                </div>
              </Group>
              <Badge color={enviado ? "teal" : resp ? "yellow" : "gray"} variant="light" size="sm">
                {enviado ? "Enviado" : resp ? "Borrador" : "Sin responder"}
              </Badge>
            </Group>

            <Stack gap="sm">
              {form.campos.map(campo => {
                const archivoCampo = getRespuestaCampo(form._id, campo._id);
                return (
                  <Paper key={campo._id} withBorder radius="md" p="sm"
                    style={{ opacity: enviado ? 0.75 : 1 }}>
                    <Group gap={6} mb={6}>
                      <Text size="xs" fw={700}>{campo.etiqueta}</Text>
                      {campo.requerido && <Badge size="xs" color="red" variant="light">Requerido</Badge>}
                    </Group>
                    {campo.descripcion && <Text size="xs" c="dimmed" mb={6}>{campo.descripcion}</Text>}

                    {campo.tipo === "texto_largo" ? (
                      <Textarea
                        placeholder="Escribe aquí..."
                        value={getTexto(form._id, campo._id)}
                        onChange={e => setTexto(form._id, campo._id, e.currentTarget.value)}
                        rows={4}
                        disabled={enviado}
                        autosize
                        minRows={3}
                      />
                    ) : (
                      <Group gap={8}>
                        {archivoCampo?.url ? (
                          <Group gap={6}>
                            <Button size="xs" variant="light" color="blue"
                              leftSection={<IconExternalLink size={12} />}
                              component="a" href={archivoCampo.url} target="_blank">
                              {archivoCampo.nombre_original || "Ver PDF"}
                            </Button>
                            {!enviado && (
                              <ActionIcon size="sm" variant="subtle" color="red"
                                onClick={() => handleDeletePDF(form, campo)}>
                                <IconTrash size={13} />
                              </ActionIcon>
                            )}
                          </Group>
                        ) : (
                          !enviado && (
                            <FileButton
                              onChange={file => handleUploadPDF(form, campo, file)}
                              accept="application/pdf">
                              {props => (
                                <Button size="xs" variant="light" color="teal"
                                  leftSection={<IconUpload size={12} />}
                                  loading={uploading[`${form._id}-${campo._id}`]}
                                  {...props}>
                                  Subir PDF
                                </Button>
                              )}
                            </FileButton>
                          )
                        )}
                        {!archivoCampo?.url && <Text size="xs" c="dimmed">Sin archivo</Text>}
                      </Group>
                    )}
                  </Paper>
                );
              })}
            </Stack>

            {!enviado && (
              <Group justify="flex-end" mt="md" gap={8}>
                <Button size="xs" variant="default" radius="xl"
                  loading={saving[form._id]}
                  onClick={() => handleGuardar(form, false)}>
                  Guardar borrador
                </Button>
                <Button size="xs" color="teal" radius="xl"
                  loading={saving[form._id]}
                  onClick={() => handleGuardar(form, true)}>
                  Enviar formulario
                </Button>
              </Group>
            )}
          </Paper>
        );
      })}
    </Stack>
  );
}

// ── Modal completo del responsable ────────────────────────────────────────
function ResponsableIndicadorModal({ opened, onClose, indicador, cortesVigentes, onSaved, anioMeta, email }: {
  opened: boolean;
  onClose: () => void;
  indicador: Indicador;
  cortesVigentes: CorteVigente[];
  onSaved: (ind: Indicador) => void;
  anioMeta: number;
  email: string;
}) {
  const router = useRouter();
  const [periodos, setPeriodos] = useState<Periodo[]>([]);
  const [avancesStr, setAvancesStr] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const avanceActual = getIndicadorAvanceMostrado(indicador);

  useEffect(() => {
    if (opened) {
      setPeriodos(indicador.periodos.map(p => ({ ...p })));
      // Inicializar strings de avance para cada periodo
      const strs: Record<string, string> = {};
      indicador.periodos.forEach(p => {
        strs[p.periodo] = p.avance != null ? String(p.avance) : "";
      });
      setAvancesStr(strs);
    }
  }, [opened, indicador]);

  const updateAvanceStr = (periodo: string, value: string) => {
    // Permitir números, punto, coma y % (para metas en porcentaje)
    if (value !== "" && !/^[\d.,% ]*$/.test(value)) return;
    setAvancesStr(prev => ({ ...prev, [periodo]: value }));
  };

  // Normaliza "2%", "2,5%", "2.5" → número
  const parseAvance = (val: string): number | null => {
    if (val === "") return null;
    const limpio = val.replace("%", "").replace(",", ".").trim();
    const n = Number(limpio);
    return isNaN(n) ? null : n;
  };

  const handleSave = async () => {
    setLoading(true);
    try {
      const periodosPayload = periodos.map(p => {
        const val = parseAvance(avancesStr[p.periodo] ?? "");
        return {
          periodo: p.periodo,
          meta: p.meta,
          presupuesto_ejecutado: p.presupuesto_ejecutado ?? 0,
          avance: (val === 0 && !esPeriodoEditable(p.periodo, cortesVigentes)) ? null : val,
          resultados_alcanzados: p.resultados_alcanzados ?? "",
          logros: p.logros ?? "",
          alertas: p.alertas ?? "",
          justificacion_retrasos: p.justificacion_retrasos ?? "",
          estado_reporte: p.estado_reporte ?? "Borrador",
          fecha_envio: p.fecha_envio ?? null,
          reportado_por: p.reportado_por ?? "",
        };
      });
      const res = await axios.put(PDI_ROUTES.indicador(indicador._id), {
        periodos: periodosPayload,
        accion_id: typeof indicador.accion_id === "string"
          ? indicador.accion_id
          : indicador.accion_id._id,
        modificado_por: email,
      });
      showNotification({ title: "Guardado", message: "Avance actualizado", color: "teal" });
      onSaved(res.data);
      onClose();
    } catch {
      showNotification({ title: "Error", message: "No se pudo guardar", color: "red" });
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={
        <Group gap="sm" align="flex-start">
          <ThemeIcon size={36} radius="xl" color="violet" variant="light">
            <IconTarget size={18} />
          </ThemeIcon>
          <div style={{ flex: 1 }}>
            <Text size="lg" fw={800} lh={1.2}>{indicador.nombre}</Text>
            <Text size="sm" c="dimmed" mt={2}>{indicador.codigo}</Text>
          </div>
        </Group>
      }
      centered
      size="lg"
      radius="xl"
      padding="md"
    >
      <Stack gap="md">
        <Paper
          withBorder
          radius="xl"
          p="md"
          style={{
            background: "linear-gradient(135deg, rgba(124,58,237,0.08) 0%, rgba(59,130,246,0.04) 100%)",
          }}
        >
          <Group justify="space-between" align="flex-start" wrap="wrap">
            <div>
              <Text size="xs" tt="uppercase" fw={700} c="violet">Gestion responsable</Text>
              <Text size="sm" c="dimmed" mt={4}>
                Actualiza avances por periodo y organiza las evidencias del indicador.
              </Text>
            </div>
            <Badge color={SEMAFORO_COLOR[indicador.semaforo]} variant="light" radius="xl">
              {SEMAFORO_LABEL[indicador.semaforo]}
            </Badge>
          </Group>
        </Paper>

        <Stack gap="md">
          <div style={{
            display: "flex",
            gap: 0,
            borderRadius: 14,
            overflow: "hidden",
            border: "1px solid #ede9fe",
            background: "#faf8ff",
          }}>
            {[
              { label: `Meta ${anioMeta}`, value: String(indicador.meta_final_2029 ?? "—") },
              { label: "Seguimiento", value: indicador.tipo_seguimiento || "Semestral" },
              { label: indicador.avance_total_real != null ? "Avance total real" : "Avance actual", value: `${formatNumeroEs(avanceActual)}%` },
            ].map((s, i, arr) => (
              <div key={s.label} style={{
                flex: 1,
                padding: "12px 16px",
                borderRight: i < arr.length - 1 ? "1px solid #ede9fe" : "none",
              }}>
                <Text size="xs" fw={600} c="violet.6">{s.label}</Text>
                <Text size="lg" fw={600} c="dimmed" mt={2} style={{ textTransform: "capitalize" }}>{s.value}</Text>
              </div>
            ))}
          </div>

          {periodos.length === 0 ? (
            <Paper withBorder radius="lg" p="md">
              <Text size="sm" c="dimmed" ta="center">Sin periodos registrados</Text>
            </Paper>
          ) : (
            periodos.map((p) => {
              const editable = esPeriodoEditable(p.periodo, cortesVigentes);
              const metaNumerica = p.meta != null ? parseAvance(String(p.meta)) : null;
              const avanceNumerico = parseAvance(avancesStr[p.periodo] ?? "");
              const porcentaje = metaNumerica && metaNumerica > 0 && avanceNumerico != null
                ? Math.min((avanceNumerico / metaNumerica) * 100, 100)
                : null;

              const corte = cortesVigentes.find(c => c.nombre === p.periodo);
              const fmtFecha = (f: string | null) => f ? new Date(f).toLocaleDateString("es-CO", { day: "2-digit", month: "2-digit", year: "numeric" }) : null;
              const fechaInicio = fmtFecha(corte?.fecha_inicio ?? null);
              const fechaFin = fmtFecha(corte?.fecha_fin ?? null);

              return (
                <Paper
                  key={p.periodo}
                  withBorder
                  radius="xl"
                  p="md"
                  style={{
                    borderLeft: `4px solid ${editable ? "#7c3aed" : "#cbd5e1"}`,
                    background: editable ? "rgba(255,255,255,0.96)" : "rgba(248,250,252,0.96)",
                  }}
                >
                  <Group justify="space-between" align="flex-start" mb="sm" wrap="wrap">
                    <div>
                      <Group gap={8}>
                        <Text size="lg" fw={800}>{p.periodo}</Text>
                        <Badge size="sm" radius="xl" color={editable ? "violet" : "gray"} variant="light">
                          {editable ? "Abierto" : "Cerrado"}
                        </Badge>
                      </Group>
                      {(fechaInicio || fechaFin) && (
                        <Text size="xs" c="dimmed" mt={3}>
                          {fechaInicio && fechaFin
                            ? `${fechaInicio} — ${fechaFin}`
                            : fechaInicio
                            ? `Desde ${fechaInicio}`
                            : `Hasta ${fechaFin}`}
                        </Text>
                      )}
                      <Text size="sm" c="dimmed" mt={4}>Meta definida: <b>{p.meta ?? "—"}</b></Text>
                    </div>
                    <TextInput
                      label="Avance reportado"
                      placeholder={editable
                        ? (String(p.meta ?? "").includes("%") ? "Ej: 2%" : "Ej: 1")
                        : "Periodo cerrado"}
                      value={avancesStr[p.periodo] ?? ""}
                      onChange={(e) => editable && updateAvanceStr(p.periodo, e.currentTarget.value)}
                      style={{ width: 150 }}
                      size="sm"
                      disabled={!editable}
                    />
                  </Group>

                  {porcentaje != null && (
                    <>
                      <Group justify="space-between" mb={6}>
                        <Text size="xs" c="dimmed">Progreso del periodo</Text>
                        <Text size="xs" fw={700}>{Math.round(porcentaje)}%</Text>
                      </Group>
                      <Progress
                        value={porcentaje}
                        color={editable ? "violet" : "gray"}
                        size="sm"
                        radius="xl"
                      />
                    </>
                  )}
                </Paper>
              );
            })
          )}

          <Button
            variant="light"
            color="violet"
            radius="xl"
            fullWidth
            leftSection={<IconForms size={16} />}
            onClick={() => { onClose(); router.push(`/pdi/indicadores/${indicador._id}`); }}
          >
            Subir evidencias y formularios
          </Button>

          <Group justify="flex-end" pt="xs" style={{ borderTop: "1px solid var(--mantine-color-gray-2)" }}>
            <Button variant="default" radius="xl" onClick={onClose}>Cancelar</Button>
            <Button
              loading={loading}
              onClick={handleSave}
              color="violet"
              radius="xl"
              disabled={periodos.length > 0 && periodos.every(p => !esPeriodoEditable(p.periodo, cortesVigentes))}
            >
              Guardar avances
            </Button>
          </Group>
        </Stack>
      </Stack>
    </Modal>
  );
}

// ── Card de indicador ──────────────────────────────────────────────────────
function MiIndicadorCard({ indicador: indInicial, cortesVigentes, onUpdated, aniosPdi, anioMeta, email, esLider = false, esResponsable = true, responsablesReporte = [] }: {
  indicador: Indicador;
  cortesVigentes: CorteVigente[];
  onUpdated: (ind: Indicador) => void;
  aniosPdi: number[];
  anioMeta: number;
  email: string;
  esLider?: boolean;
  esResponsable?: boolean;
  responsablesReporte?: string[];
}) {
  const router = useRouter();
  const [ind, setInd] = useState(indInicial);
  const [open, setOpen] = useState(false);
  const [showAnios, setShowAnios] = useState(false);

  useEffect(() => { setInd(indInicial); }, [indInicial]);

  const handleSaved = (updated: Indicador) => {
    setInd(updated);
    onUpdated(updated);
  };

  // Para indicadores acumulados/último_valor, avance_total_real es el % real de cumplimiento
  const avanceMostrado = getIndicadorAvanceMostrado(ind);
  const avanceBarra = Math.min(Math.max(avanceMostrado, 0), 100);
  const avanceVisible = avanceBarra;
  const barColor = avanceMostrado >= 70 ? "#22c55e" : avanceMostrado >= 40 ? "#f59e0b" : "#ef4444";
  const periodoSugeridoEvaluacion = getPeriodoSugeridoParaEvaluacion(ind);
  const reportesPendientes = esResponsable ? getReportesPendientesAccion([ind], cortesVigentes) : [];
  const evaluacionesPendientes = esLider ? getEvaluacionesPendientesAccion([ind]) : [];
  const reportesRealizados = getReportesRealizadosAccion([ind], cortesVigentes);
  const tieneReporteRechazado = reportesPendientes.some((r) => r.estado === "Rechazado");
  const alertaPendiente = reportesPendientes.length > 0
    ? {
        label: tieneReporteRechazado ? "Corregir reporte" : "Pendiente por reportar",
        color: tieneReporteRechazado ? "red" : "orange",
        borderColor: tieneReporteRechazado ? "rgba(239,68,68,0.78)" : "rgba(249,115,22,0.78)",
        shadow: tieneReporteRechazado ? "0 0 0 3px rgba(239,68,68,0.14)" : "0 0 0 3px rgba(249,115,22,0.14)",
        hoverShadow: tieneReporteRechazado ? "rgba(239,68,68,0.24)" : "rgba(249,115,22,0.24)",
        cortes: reportesPendientes.map((r) => r.corte),
      }
    : evaluacionesPendientes.length > 0
    ? {
        label: "Pendiente por evaluar",
        color: "teal",
        borderColor: "rgba(20,184,166,0.78)",
        shadow: "0 0 0 3px rgba(20,184,166,0.14)",
        hoverShadow: "rgba(20,184,166,0.24)",
        cortes: evaluacionesPendientes.map((e) => e.corte),
      }
    : null;

  return (
    <Paper withBorder radius="xl" p="lg" shadow="xs"
      style={{
        transition: "box-shadow .2s, transform .2s, border-color .2s",
        position: "relative",
        border: alertaPendiente ? `2px solid ${alertaPendiente.borderColor}` : undefined,
        boxShadow: alertaPendiente?.shadow,
      }}
      onMouseEnter={e => {
        (e.currentTarget as HTMLElement).style.transform = "translateY(-2px)";
        (e.currentTarget as HTMLElement).style.boxShadow = alertaPendiente
          ? `${alertaPendiente.shadow}, 0 8px 32px ${alertaPendiente.hoverShadow}`
          : "0 8px 32px rgba(0,0,0,0.10)";
      }}
      onMouseLeave={e => {
        (e.currentTarget as HTMLElement).style.transform = "";
        (e.currentTarget as HTMLElement).style.boxShadow = alertaPendiente?.shadow ?? "";
      }}
    >
      <Badge
        color={SEMAFORO_COLOR[ind.semaforo]}
        variant="light" size="sm" radius="xl"
        style={{ position: "absolute", top: 12, right: 12 }}
      >
        {SEMAFORO_LABEL[ind.semaforo]}
      </Badge>

      {/* Header */}
      <Group gap={8} mb="xs">
        <ThemeIcon size={32} radius="xl" color="violet" variant="light">
          <IconTarget size={17} />
        </ThemeIcon>
        <div style={{ flex: 1, minWidth: 0, paddingRight: 80 }}>
          <Text size="xs" fw={700} c="dimmed">{ind.codigo}</Text>
          <Text size="sm" style={{ lineHeight: 1.3 }}>{ind.nombre}</Text>
        </div>
      </Group>

      {alertaPendiente && (
        <Badge
          color={alertaPendiente.color}
          variant="light"
          radius="xl"
          size="sm"
          mb="sm"
          leftSection={<IconFlag size={10} />}
        >
          {alertaPendiente.label} · {alertaPendiente.cortes.join(", ")}
        </Badge>
      )}

      {reportesRealizados.map((r) => (
        <Badge
          key={`hecho-${r.corte}`}
          color="green"
          variant="light"
          radius="xl"
          size="sm"
          mb="sm"
          ml={alertaPendiente ? 4 : 0}
          leftSection={<IconCircleCheck size={11} />}
        >
          Ya reportado · {r.corte} · {r.estado}
        </Badge>
      ))}

      {ind.indicador_resultado && (
        <Text size="xs" c="dimmed" mb="sm">{ind.indicador_resultado}</Text>
      )}

      {/* Avance */}
      <Group justify="space-between" align="flex-end" mb={6}>
        <div>
          <Text size="2rem" fw={800} lh={1}>{formatNumeroEs(avanceVisible)}%</Text>
        </div>
        {ind.meta_final_2029 != null && (
          <div style={{ textAlign: "right" }}>
            <Text size="lg" fw={700}>{formatNumeroEs(ind.meta_final_2029)}</Text>
            <Text size="xs" c="dimmed">Meta {anioMeta}</Text>
          </div>
        )}
      </Group>

      <Group gap={8} align="center" mb={showAnios ? 6 : 12}>
        <Box style={{ flex: 1, height: 10, borderRadius: 99, background: "var(--mantine-color-default-hover)", overflow: "hidden" }}>
          <Box style={{ height: "100%", width: `${avanceBarra}%`, background: barColor, borderRadius: 99, transition: "width .4s" }} />
        </Box>
        <ActionIcon
          size="xs" variant="subtle" color="violet"
          onClick={() => setShowAnios(v => !v)}
          title="Ver avance por año"
        >
          <IconChevronDown size={13} style={{ transform: showAnios ? "rotate(180deg)" : "none", transition: "transform .2s" }} />
        </ActionIcon>
      </Group>

      {showAnios && (
        <>
          <Group gap={6} mb={6} wrap="wrap">
            {(aniosPdi.length ? aniosPdi.map(String) : Object.keys(ind.avances_por_anio ?? {}).sort()).map((anio) => {
              const val = ind.avances_por_anio?.[anio];
              const tieneData = val != null;
              const valFinal = ind.avances_por_anio_vs_meta_final?.[anio];
              return (
                <Box
                  key={anio}
                  style={{
                    background: "rgba(124,58,237,0.07)",
                    border: "1px solid rgba(124,58,237,0.18)",
                    borderRadius: 8,
                    padding: "3px 10px",
                    textAlign: "center",
                    minWidth: 60,
                  }}
                >
                  <Text size="10px" c="dimmed" fw={700}>{anio}</Text>
                  <Text size="xs" fw={800} c={tieneData ? "violet" : "dimmed"}>
                    {tieneData ? `${formatNumeroEs(Number(val), 1, 1)}%` : "0,0%"}
                  </Text>
                  {valFinal != null && (
                    <Text size="9px" c="dimmed">vs meta: {formatNumeroEs(Number(valFinal), 1, 1)}%</Text>
                  )}
                </Box>
              );
            })}
          </Group>
        </>
      )}

      {/* Mini stats: % actual (periodo vigente) | Fórmula */}
      {(() => {
        const stats = [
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

      {ind.observaciones && (
        <Text size="xs" c="dimmed" mb="sm">Obs: {ind.observaciones}</Text>
      )}

      {(ind.fecha_inicio || ind.fecha_fin) && (
        <Text size="xs" c="dimmed" mb="sm">
          Vigencia: <b>{formatFecha(ind.fecha_inicio) ?? "Sin inicio"}</b> a <b>{formatFecha(ind.fecha_fin) ?? "Sin fin"}</b>
        </Text>
      )}

      {/* Contexto */}
      <Text size="xs" c="dimmed" mb="sm">
        Acción: <b>{typeof ind.accion_id === "string" ? ind.accion_id : ind.accion_id.nombre}</b>
      </Text>

      {/* Resumen periodos colapsable */}
      {ind.periodos.length > 0 && (
        <>
          <Button
            variant="light" color="violet" radius="xl" size="xs" fullWidth
            rightSection={open ? <IconChevronUp size={13} /> : <IconChevronDown size={13} />}
            onClick={() => setOpen(v => !v)}
          >
            {open ? "Ocultar periodos" : `Ver periodos (${ind.periodos.length})`}
          </Button>
          {open && (
            <Stack gap={6} mt="sm">
              {[...ind.periodos].sort((a, b) => a.periodo.localeCompare(b.periodo)).map(p => (
                <Paper key={p.periodo} withBorder radius="md" p="sm">
                  <Group justify="space-between">
                    <Text size="sm" fw={700}>{p.periodo}</Text>
                    <Group gap={12}>
                      <Text size="xs" c="dimmed">Meta: <b>{p.meta ?? "—"}</b></Text>
                      <Text size="xs" c="dimmed">Avance: <b>{formatPeriodoAvance(ind, p.avance)}</b></Text>
                    </Group>
                  </Group>
                  {p.avance != null && p.meta != null && Number(p.meta) > 0 && (
                    <Progress
                      value={Math.min((Number(p.avance) / Number(p.meta)) * 100, 100)}
                      color="violet" size="xs" radius="xl" mt={6}
                    />
                  )}
                </Paper>
              ))}
            </Stack>
          )}
        </>
      )}

      {/* Botón principal de gestión */}
      <Stack gap="xs" mt="sm">
        {esResponsable && (
          <Button
            fullWidth
            variant="gradient"
            gradient={{ from: "violet", to: "blue", deg: 135 }}
            radius="xl"
            size="sm"
            leftSection={<IconEdit size={15} />}
            onClick={() => router.push(`/pdi/mis-indicadores/${ind._id}/subir-evidencias?origen=mis-indicadores&esLider=${esLider ? "1" : "0"}`)}
          >
            Actualizar avances y evidencias
          </Button>
        )}
        {esLider && !esResponsable && responsablesReporte.length > 0 && (
          <Text size="xs" c="dimmed" ta="center">
            {responsablesReporte.length > 1 ? "Reportan: " : "Reporta: "}
            <b>{responsablesReporte.join(", ")}</b>
          </Text>
        )}
        {/* Si el líder también es responsable (p. ej. comparte la acción con otra persona),
            igual debe poder evaluar los reportes que otro responsable dejó pendientes. */}
        {esLider && (!esResponsable || evaluacionesPendientes.length > 0) && (
          <Button
            fullWidth
            variant="light"
            color="teal"
            radius="xl"
            size="sm"
            leftSection={<IconListCheck size={15} />}
            onClick={() => router.push(
              `/pdi/mis-indicadores/${ind._id}?modo=evaluar&origen=mis-indicadores${periodoSugeridoEvaluacion ? `&periodo=${encodeURIComponent(periodoSugeridoEvaluacion)}` : ""}`
            )}
          >
            Ver reportes y evaluar
          </Button>
        )}
      </Stack>
    </Paper>
  );
}

function SolicitudCambioModal({
  opened,
  onClose,
  entity,
  requesterName,
  requesterEmail,
}: {
  opened: boolean;
  onClose: () => void;
  entity: CambioEntityContext | null;
  requesterName: string;
  requesterEmail: string;
}) {
  const [solicitudes, setSolicitudes] = useState<SolicitudCambio[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [tipoCambio, setTipoCambio] = useState<"meta" | "presupuesto" | "cronograma">("meta");
  const [indicadorSeleccionado, setIndicadorSeleccionado] = useState<string | null>(null);
  const [metaSeleccionada, setMetaSeleccionada] = useState<string | null>(null);
  const [justificacion, setJustificacion] = useState("");
  const [valorAnterior, setValorAnterior] = useState("");
  const [valorPropuesto, setValorPropuesto] = useState("");
  const [fechaInicioPropuesta, setFechaInicioPropuesta] = useState("");
  const [fechaFinPropuesta, setFechaFinPropuesta] = useState("");

  const indicadoresDisponibles = Array.from(new Map(
    (entity?.metasPeriodo ?? []).map((meta) => [meta.indicadorId, {
      value: meta.indicadorId,
      label: `${meta.indicadorCodigo} · ${meta.indicadorNombre}`,
      codigo: meta.indicadorCodigo,
      nombre: meta.indicadorNombre,
      fechaInicio: meta.fechaInicio,
      fechaFin: meta.fechaFin,
    }])
  ).values());

  const metasFiltradas = (entity?.metasPeriodo ?? []).filter((meta) =>
    !indicadorSeleccionado || meta.indicadorId === indicadorSeleccionado
  );

  const indicadorActual = indicadoresDisponibles.find((indicador) => indicador.value === indicadorSeleccionado);

  useEffect(() => {
    if (!opened || !entity) return;
    setLoading(true);
    axios.get(PDI_ROUTES.cambios(), { params: { entidad_id: entity.id, entidad_tipo: entity.tipo } })
      .then((res) => setSolicitudes(res.data?.data ?? []))
      .catch(() => setSolicitudes([]))
      .finally(() => setLoading(false));
  }, [opened, entity]);

  useEffect(() => {
    if (!opened || !entity) return;
    setTipoCambio("meta");
    setIndicadorSeleccionado(entity.metasPeriodo?.[0]?.indicadorId ?? null);
    setMetaSeleccionada(entity.metasPeriodo?.[0]?.value ?? null);
    setJustificacion("");
    setValorAnterior("");
    setValorPropuesto("");
    setFechaInicioPropuesta("");
    setFechaFinPropuesta("");
  }, [opened, entity]);

  useEffect(() => {
    if (!metasFiltradas.length) {
      setMetaSeleccionada(null);
      return;
    }
    if (!metasFiltradas.some((meta) => meta.value === metaSeleccionada)) {
      setMetaSeleccionada(metasFiltradas[0]?.value ?? null);
    }
  }, [metaSeleccionada, metasFiltradas]);

  useEffect(() => {
    if (!entity) return;

    if (tipoCambio === "presupuesto") {
      setValorAnterior(entity.valorPresupuesto != null ? formatCOP(entity.valorPresupuesto) : "");
      return;
    }

    if (tipoCambio === "cronograma") {
      setValorAnterior(
        `Inicio: ${formatFecha(indicadorActual?.fechaInicio) ?? "Sin inicio"} · Fin: ${formatFecha(indicadorActual?.fechaFin) ?? "Sin fin"}`
      );
      return;
    }

    const metaActual = entity.metasPeriodo?.find((meta) => meta.value === metaSeleccionada);
    setValorAnterior(metaActual?.metaActual ?? "");
  }, [entity, tipoCambio, metaSeleccionada, indicadorActual]);

  const handleSave = async () => {
    if (!entity || !justificacion.trim()) {
      showNotification({ title: "Error", message: "Completa la justificacion de la solicitud", color: "red" });
      return;
    }

    const metaActual = entity.metasPeriodo?.find((meta) => meta.value === metaSeleccionada);
    if (tipoCambio === "meta" && !metaActual) {
      showNotification({ title: "Error", message: "Selecciona la meta del periodo a modificar", color: "red" });
      return;
    }
    if (tipoCambio !== "cronograma" && !valorPropuesto.trim()) {
      showNotification({ title: "Error", message: "Completa el nuevo valor solicitado", color: "red" });
      return;
    }
    if (tipoCambio === "cronograma" && !indicadorActual) {
      showNotification({ title: "Error", message: "Selecciona el indicador a modificar", color: "red" });
      return;
    }
    if (tipoCambio === "cronograma" && !fechaInicioPropuesta && !fechaFinPropuesta) {
      showNotification({ title: "Error", message: "Ingresa al menos una fecha nueva para el indicador", color: "red" });
      return;
    }

    setSaving(true);
    try {
      const valorPropuestoCronograma = `Inicio: ${fechaInicioPropuesta || "Sin cambio"} · Fin: ${fechaFinPropuesta || "Sin cambio"}`;
      const payload = {
        entidad_tipo: entity.tipo,
        entidad_id: entity.id,
        entidad_codigo: entity.codigo,
        entidad_nombre: entity.nombre,
        tipo_cambio: tipoCambio as TipoCambio,
        campo_afectado: tipoCambio === "presupuesto"
          ? "presupuesto"
          : tipoCambio === "cronograma"
            ? `cronograma_${indicadorActual?.codigo ?? "indicador"}`
            : `meta_${metaActual?.periodo ?? ""}`,
        descripcion: tipoCambio === "presupuesto"
          ? `Solicitud de ajuste de presupuesto para ${entity.codigo}`
          : tipoCambio === "cronograma"
            ? `Solicitud de ajuste de fechas para ${indicadorActual?.codigo ?? "indicador"} en ${entity.codigo}`
            : `Solicitud de ajuste de meta para ${metaActual?.indicadorCodigo ?? "indicador"} · ${metaActual?.periodo ?? ""}`,
        justificacion: justificacion.trim(),
        valor_anterior: valorAnterior.trim() || null,
        valor_propuesto: tipoCambio === "cronograma"
          ? valorPropuestoCronograma
          : tipoCambio === "presupuesto" && valorPropuesto.trim()
          ? formatCOP(Number(valorPropuesto.trim().replace(/[^\d]/g, "")))
          : valorPropuesto.trim() || null,
        solicitado_por: requesterName || "Responsable PDI",
        solicitado_email: requesterEmail,
        periodo: tipoCambio === "meta" ? (metaActual?.periodo ?? "") : "",
      };
      const res = await axios.post(PDI_ROUTES.cambios(), payload);
      setSolicitudes((prev) => [res.data, ...prev]);
      setJustificacion("");
      setValorPropuesto("");
      setFechaInicioPropuesta("");
      setFechaFinPropuesta("");
      showNotification({ title: "Solicitud creada", message: "Se registro la solicitud de cambio", color: "teal" });
    } catch (e: any) {
      showNotification({ title: "Error", message: e.response?.data?.error ?? "No se pudo crear la solicitud", color: "red" });
    } finally {
      setSaving(false);
    }
  };

  if (!entity) return null;

  return (
    <Modal opened={opened} onClose={onClose} centered size="xl" radius="xl" title="Gestion de cambios">
      <Stack gap="md">
        <Paper withBorder radius="xl" p="md" style={{ background: "linear-gradient(135deg, rgba(124,58,237,0.08) 0%, rgba(59,130,246,0.04) 100%)" }}>
          <Group justify="space-between" align="flex-start" wrap="wrap">
            <div>
              <Text size="xs" fw={700} c="violet" tt="uppercase">{entity.tipo}</Text>
              <Text fw={800} size="lg">{entity.codigo}:{entity.nombre}</Text>
              <Text size="sm" c="dimmed" mt={4}>
                Puedes solicitar cambios de meta por periodo o fechas de un indicador.
              </Text>
            </div>
            <Badge color="violet" variant="light" radius="xl">{solicitudes.length} solicitud{solicitudes.length === 1 ? "" : "es"}</Badge>
          </Group>
        </Paper>

        <Paper withBorder radius="xl" p="md">
          <Text fw={700} mb="sm">Nueva solicitud</Text>
          <Stack gap="sm">
            <Select
              label="Que deseas modificar"
              data={[
                { value: "meta", label: TIPO_CAMBIO_LABEL.meta },
                { value: "cronograma", label: "Fechas del indicador" },
              ]}
              value={tipoCambio}
              onChange={(v) => setTipoCambio((v as "meta" | "cronograma") ?? "meta")}
            />
            {(tipoCambio === "meta" || tipoCambio === "cronograma") && (
              <Select
                label="Indicador"
                placeholder="Selecciona el indicador"
                data={indicadoresDisponibles}
                value={indicadorSeleccionado}
                onChange={setIndicadorSeleccionado}
                searchable
              />
            )}
            {tipoCambio === "meta" && (
              <>
                <Select
                  label="Meta por periodo"
                  placeholder="Selecciona el periodo"
                  data={metasFiltradas}
                  value={metaSeleccionada}
                  onChange={setMetaSeleccionada}
                />
                <Paper withBorder radius="lg" p="sm" style={{ background: "rgba(248,245,255,0.75)" }}>
                  <Text size="xs" fw={700} c="violet" tt="uppercase" mb={4}>Contexto de la meta</Text>
                  <Text size="sm"><b>Indicador:</b> {entity.metasPeriodo?.find((meta) => meta.value === metaSeleccionada)?.indicadorCodigo ?? "Sin dato"} · {entity.metasPeriodo?.find((meta) => meta.value === metaSeleccionada)?.indicadorNombre ?? ""}</Text>
                  <Text size="sm"><b>Periodo:</b> {entity.metasPeriodo?.find((meta) => meta.value === metaSeleccionada)?.periodo ?? "Sin dato"}</Text>
                  <Text size="sm"><b>Meta actual:</b> {entity.metasPeriodo?.find((meta) => meta.value === metaSeleccionada)?.metaActual ?? "Sin dato"}</Text>
                </Paper>
              </>
            )}
            {tipoCambio === "cronograma" && (
              <Paper withBorder radius="lg" p="sm" style={{ background: "rgba(248,245,255,0.75)" }}>
                <Text size="xs" fw={700} c="violet" tt="uppercase" mb={4}>Fechas actuales del indicador</Text>
                <Text size="sm"><b>Indicador:</b> {indicadorActual?.codigo ?? "Sin dato"} · {indicadorActual?.nombre ?? ""}</Text>
                <Text size="sm"><b>Inicio actual:</b> {formatFecha(indicadorActual?.fechaInicio) ?? "Sin inicio"}</Text>
                <Text size="sm"><b>Fin actual:</b> {formatFecha(indicadorActual?.fechaFin) ?? "Sin fin"}</Text>
              </Paper>
            )}
            <TextInput
              label={tipoCambio === "presupuesto" ? "Valor actual del presupuesto" : tipoCambio === "cronograma" ? "Fechas actuales" : "Meta actual"}
              value={valorAnterior}
              readOnly
            />
            {tipoCambio === "cronograma" ? (
              <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
                <TextInput
                  type="date"
                  label="Nueva fecha de inicio"
                  value={fechaInicioPropuesta}
                  onChange={(e) => setFechaInicioPropuesta(e.currentTarget.value)}
                  placeholder={formatFechaInput(indicadorActual?.fechaInicio)}
                />
                <TextInput
                  type="date"
                  label="Nueva fecha de fin"
                  value={fechaFinPropuesta}
                  onChange={(e) => setFechaFinPropuesta(e.currentTarget.value)}
                  placeholder={formatFechaInput(indicadorActual?.fechaFin)}
                />
              </SimpleGrid>
            ) : (
              <TextInput
                label={tipoCambio === "presupuesto" ? "Nuevo presupuesto solicitado" : "Nuevo valor de la meta"}
                placeholder={tipoCambio === "presupuesto" ? "Ej: 8.000.000" : "Ej: 12% o 300"}
                value={valorPropuesto}
                onChange={(e) => {
                  if (tipoCambio === "presupuesto") {
                    const raw = e.currentTarget.value.replace(/[^\d]/g, "");
                    setValorPropuesto(
                      raw ? new Intl.NumberFormat("es-CO").format(Number(raw)) : ""
                    );
                  } else {
                    setValorPropuesto(e.currentTarget.value);
                  }
                }}
              />
            )}
            <Textarea
              label="Justificacion"
              placeholder={tipoCambio === "cronograma"
                ? "Explica por que necesitas cambiar las fechas del indicador."
                : "Explica por que necesitas este cambio."}
              value={justificacion}
              onChange={(e) => setJustificacion(e.currentTarget.value)}
              rows={3}
            />
            <Group justify="flex-end">
              <Button variant="default" radius="xl" onClick={onClose}>Cerrar</Button>
              <Button radius="xl" color="violet" loading={saving} onClick={handleSave}>Enviar solicitud</Button>
            </Group>
          </Stack>
        </Paper>

        <Paper withBorder radius="xl" p="md">
          <Text fw={700} mb="sm">Trazabilidad de solicitudes</Text>
          {loading ? (
            <Center py="md"><Loader size="sm" /></Center>
          ) : solicitudes.length === 0 ? (
            <Text size="sm" c="dimmed">No hay solicitudes registradas para esta entidad.</Text>
          ) : (
            <Stack gap="sm">
              {solicitudes.map((sol) => (
                <Paper key={sol._id} withBorder radius="lg" p="sm" style={{ background: "rgba(255,255,255,0.9)" }}>
                  <Group justify="space-between" align="flex-start" mb={6}>
                    <div>
                      <Group gap={8}>
                        <Badge color="violet" variant="light" size="sm">
                          {sol.tipo_cambio === "meta"
                            ? TIPO_CAMBIO_LABEL.meta
                            : sol.tipo_cambio === "cronograma"
                              ? "Fechas del indicador"
                              : TIPO_CAMBIO_LABEL.presupuesto}
                        </Badge>
                        <Badge color={ESTADO_CAMBIO_COLOR[sol.estado]} variant="light" size="sm">{sol.estado}</Badge>
                      </Group>
                      <Text fw={600} mt={6}>{sol.descripcion}</Text>
                    </div>
                    <Text size="xs" c="dimmed">{new Date(sol.fecha_solicitud).toLocaleDateString("es-CO")}</Text>
                  </Group>
                  {sol.justificacion && <Text size="sm" c="dimmed">{sol.justificacion}</Text>}
                  {(sol.valor_anterior != null || sol.valor_propuesto != null) && (
                    <Group gap="lg" mt={8}>
                      {sol.valor_anterior != null && <Text size="xs" c="dimmed">Anterior: <b>{String(sol.valor_anterior)}</b></Text>}
                      {sol.valor_propuesto != null && <Text size="xs" c="dimmed">Propuesto: <b>{String(sol.valor_propuesto)}</b></Text>}
                      {sol.periodo && <Text size="xs" c="dimmed">Periodo: <b>{sol.periodo}</b></Text>}
                    </Group>
                  )}
                </Paper>
              ))}
            </Stack>
          )}
        </Paper>
      </Stack>
    </Modal>
  );
}

function AccionResponsableCard({ accion, indicadores, cortesVigentes, onUpdated, aniosPdi, anioMeta, onSolicitarCambio, email, esLider = false, esResponsable = true, canManage = true }: {
  accion: Accion;
  indicadores: Indicador[];
  cortesVigentes: CorteVigente[];
  onUpdated: (ind: Indicador) => void;
  aniosPdi: number[];
  anioMeta: number;
  onSolicitarCambio: (entity: CambioEntityContext) => void;
  email: string;
  esLider?: boolean;
  esResponsable?: boolean;
  canManage?: boolean;
}) {
  const [openAccion, setOpenAccion] = useState(false);
  // Presupuesto y ejecución por año arrancan contraídos: el total se ve en
  // la casilla "Presupuesto" junto a Avance/Indicadores.
  const [openPresupuesto, setOpenPresupuesto] = useState(false);
  const [presupuestoRows, setPresupuestoRows] = useState<PresupuestoSheetRow[]>([]);

  // Presupuesto/ejecucion real del año vigente (hoja "Proyecto 2026" en
  // Google Sheets, ver controllers/pdiPresupuesto.js). Los demas años del
  // PDI siguen viniendo de la asignacion manual del formulario.
  useEffect(() => {
    axios.get(PDI_ROUTES.presupuestoData())
      .then((res) => setPresupuestoRows(res.data?.rows ?? []))
      .catch(() => {});
  }, []);

  const presupuestoReal = useMemo(
    () => sumPresupuestoRowsForAccion(presupuestoRows, accion.codigo),
    [presupuestoRows, accion.codigo]
  );

  // Presupuesto total de la acción: suma de los años del PDI (el año vigente
  // con el dato real de la hoja de presupuesto), igual que el detalle por año.
  const presupuestoTotalAccion = (() => {
    const ppa = accion.presupuesto_por_anio ?? {};
    const anios = Object.keys(ppa);
    if (!anios.length) return Number(accion.presupuesto) || 0;
    return anios.reduce((sum, anio) => {
      const usaReal = anio === ANIO_ACTUAL && !!presupuestoReal;
      return sum + (usaReal ? presupuestoReal!.presupuesto : Number(ppa[anio] ?? 0));
    }, 0);
  })();

  const avanceAccion = indicadores.length
    ? getWeightedProgress(indicadores, (indicador) => getIndicadorAvancePonderado(indicador))
    : Number(accion.avance) || 0;
  const semaforoAccion = getSemaforoByAvance(avanceAccion);
  const avanceAccionBarra = Math.min(Math.max(avanceAccion, 0), 100);
  const reportesPendientes = esResponsable ? getReportesPendientesAccion(indicadores, cortesVigentes) : [];
  const evaluacionesPendientes = esLider ? getEvaluacionesPendientesAccion(indicadores) : [];
  const reportesRealizados = esResponsable ? getReportesRealizadosAccion(indicadores, cortesVigentes) : [];
  const responsablesReporte = Array.isArray(accion.responsables) && accion.responsables.length > 0
    ? accion.responsables.map((r) => r.nombre).filter(Boolean)
    : accion.responsable ? [accion.responsable] : [];
  return (
    <Paper withBorder radius="xl" p="lg"
      style={{ background: "rgba(255,255,255,0.72)", cursor: "pointer", transition: "box-shadow 0.2s" }}
      onMouseEnter={(e) => { e.currentTarget.style.boxShadow = "0 4px 20px rgba(253,126,20,0.28)"; }}
      onMouseLeave={(e) => { e.currentTarget.style.boxShadow = ""; }}
      onClick={(e) => { e.stopPropagation(); setOpenAccion((o) => !o); }}
    >
      <Group justify="space-between" align="flex-start" mb={openAccion ? "md" : 0} wrap="nowrap">
        <Group gap="md" align="flex-start" style={{ flex: 1, minWidth: 0 }}>
          <ThemeIcon size={40} radius="xl" color="blue" variant="light">
            <IconTrendingUp size={20} />
          </ThemeIcon>
          <div style={{ flex: 1, minWidth: 0, textAlign: "left" }}>
            <Text size="xs" fw={700} c="dimmed">{accion.codigo}</Text>
            <Text size="lg" style={{ lineHeight: 1.25, WebkitBackgroundClip: "text", WebkitTextFillColor: "dark", backgroundClip: "text" }}>{accion.nombre}</Text>
            {responsablesReporte.length > 0 && (
              <Text size="xs" c="dimmed" mt={4}>
                {responsablesReporte.length > 1 ? "Responsables de reportar: " : "Responsable de reportar: "}
                <b>{responsablesReporte.join(", ")}</b>
              </Text>
            )}
            {(reportesPendientes.length > 0 || evaluacionesPendientes.length > 0 || reportesRealizados.length > 0) && (
              <Group gap={4} mt={8} wrap="wrap">
                {reportesRealizados.map((r) => (
                  <Badge
                    key={`hecho-${r.indicadorId}-${r.corte}`}
                    size="sm"
                    color="green"
                    variant="light"
                    radius="xl"
                    leftSection={<IconCircleCheck size={10} />}
                  >
                    Ya reportado · {r.indicadorCodigo} · {r.corte} · {r.estado}
                  </Badge>
                ))}
                {reportesPendientes.map((r) => (
                  <Badge
                    key={`rep-${r.indicadorId}-${r.corte}`}
                    size="sm"
                    color={r.estado === "Rechazado" ? "red" : "orange"}
                    variant="filled"
                    radius="xl"
                    leftSection={<IconFlag size={10} />}
                  >
                    Reportar · {r.indicadorCodigo} · {r.corte}{r.estado === "Rechazado" ? " · Rechazado" : ""}
                  </Badge>
                ))}
                {evaluacionesPendientes.map((e) => (
                  <Badge
                    key={`eval-${e.indicadorId}-${e.corte}`}
                    size="sm"
                    color="teal"
                    variant="filled"
                    radius="xl"
                    leftSection={<IconFlag size={10} />}
                  >
                    Evaluar · {e.indicadorCodigo} · {e.corte}
                  </Badge>
                ))}
              </Group>
            )}
          </div>
        </Group>
        <Group gap="sm" onClick={(e) => e.stopPropagation()}>
          {canManage && (
          <Button
            variant="light"
            color="violet"
            radius="xl"
            size="xs"
            leftSection={<IconGitPullRequest size={14} />}
            onClick={() => onSolicitarCambio({
              id: accion._id,
              tipo: "accion",
              codigo: accion.codigo,
              nombre: accion.nombre,
              valorPresupuesto: accion.presupuesto,
              metasPeriodo: indicadores.flatMap((indicador) =>
                indicador.periodos.map((periodo) => ({
                  value: `${indicador._id}-${periodo.periodo}`,
                  label: `${indicador.codigo} · ${periodo.periodo} · Actual: ${String(periodo.meta ?? "Sin dato")}`,
                  periodo: periodo.periodo,
                  metaActual: String(periodo.meta ?? "Sin dato"),
                  indicadorId: indicador._id,
                  indicadorCodigo: indicador.codigo,
                  indicadorNombre: indicador.nombre,
                  fechaInicio: indicador.fecha_inicio,
                  fechaFin: indicador.fecha_fin,
                }))
              ),
            })}
          >
            Solicitar cambio
          </Button>
          )}
          <Badge color={SEMAFORO_COLOR[semaforoAccion]} variant="light" radius="xl">
            {SEMAFORO_LABEL[semaforoAccion]}
          </Badge>
        </Group>
      </Group>

      <Collapse in={openAccion} onClick={(e) => e.stopPropagation()}>
        <SimpleGrid cols={{ base: 2, sm: 3 }} spacing="sm" mb="md">
          {[
            { label: "Avance", value: `${avanceAccion}%` },
            { label: "Indicadores", value: indicadores.length },
            { label: "Presupuesto", value: formatCOP(presupuestoTotalAccion) },
          ].map((item) => (
            <Box
              key={item.label}
              style={{
                textAlign: "center",
                background: "var(--mantine-color-default-hover)",
                borderRadius: 14,
                padding: "10px 6px",
              }}
            >
              <Text fw={800} size="lg" lh={1}>{item.value}</Text>
              <Text size="xs" c="dimmed" mt={4}>{item.label}</Text>
            </Box>
          ))}
        </SimpleGrid>

        <Box mb="md">
          <Group justify="space-between" mb={6}>
            <Text size="xs" c="dimmed">Avance de la acción</Text>
            <Text size="xs" fw={700}>{avanceAccion}%</Text>
          </Group>
          <Progress value={avanceAccionBarra} color={getProgressColor(avanceAccion)} size="md" radius="xl" />
        </Box>

        {/* Presupuesto y ejecución por año: contraído por defecto */}
        {Object.keys(accion.presupuesto_por_anio ?? {}).length > 0 && (
          <Group
            gap={6}
            mb="md"
            style={{ cursor: "pointer", userSelect: "none" }}
            onClick={(e) => { e.stopPropagation(); setOpenPresupuesto((o) => !o); }}
          >
            {openPresupuesto ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
            <Text size="xs" fw={700}>
              {openPresupuesto ? "Ocultar presupuesto y ejecución por año" : "Ver presupuesto y ejecución por año"}
            </Text>
          </Group>
        )}

        <Collapse in={openPresupuesto}>
        {/* Distribución presupuestal por año */}
        {(() => {
          const ppa = accion.presupuesto_por_anio ?? {};
          const notasPorAnio = accion.notas_presupuesto_por_anio ?? {};
          const anios = Object.keys(ppa).sort();
          if (!anios.length) return null;

          const totalPres      = Number(accion.presupuesto) || 1;
          const gastoRatio     = Math.max(Number(accion.gasto) || 0, 0) / totalPres;
          const inversionRatio = Math.max(Number(accion.inversion) || 0, 0) / totalPres;

          return (
            <Box mb="md" onClick={(e) => e.stopPropagation()}>
              <Text size="xs" fw={700} mb={8}>Presupuesto</Text>
              <SimpleGrid cols={{ base: 2, sm: anios.length }} spacing="sm">
                {anios.map((anio) => {
                  const usaReal       = anio === ANIO_ACTUAL && !!presupuestoReal;
                  const asignado      = usaReal ? presupuestoReal!.presupuesto : Number(ppa[anio] ?? 0);
                  const gastoAnio     = usaReal ? presupuestoReal!.presupuestoGasto : Math.round(asignado * gastoRatio);
                  const inversionAnio = usaReal ? presupuestoReal!.presupuestoInversion : Math.round(asignado * inversionRatio);
                  const notas = (notasPorAnio[anio] ?? []).filter(Boolean);
                  const contenido = (
                    <Box key={anio} style={{ background: "var(--mantine-color-default-hover)", borderRadius: 14, padding: "12px 10px", cursor: notas.length ? "help" : undefined }}>
                      <Group gap={4} mb={6} wrap="nowrap">
                        <Text size="sm" fw={800}>{anio}</Text>
                        {notas.length > 0 && <IconNotes size={13} color="var(--mantine-color-violet-6)" />}
                      </Group>
                      <Group justify="space-between" align="flex-start" gap={2}>
                        <div>
                          <Text size="xs" c="dimmed" lh={1}>Gasto</Text>
                          <Text size="xs" fw={700} style={{ color: "#2563eb" }}>{formatCOP(gastoAnio)}</Text>
                        </div>
                        <div style={{ textAlign: "center" }}>
                          <Text size="xs" c="dimmed" lh={1}>Inversión</Text>
                          <Text size="xs" fw={700} style={{ color: "#7c3aed" }}>{formatCOP(inversionAnio)}</Text>
                        </div>
                        <div style={{ textAlign: "right" }}>
                          <Text size="xs" c="dimmed" lh={1}>Total</Text>
                          <Text size="xs" fw={700} c="dimmed">{formatCOP(asignado)}</Text>
                        </div>
                      </Group>
                    </Box>
                  );
                  if (!notas.length) return contenido;
                  return (
                    <HoverCard key={anio} width={260} shadow="md" withArrow openDelay={150} closeDelay={100}>
                      <HoverCard.Target>{contenido}</HoverCard.Target>
                      <HoverCard.Dropdown onClick={(e) => e.stopPropagation()}>
                        <Text size="xs" fw={700} mb={4}>¿A dónde va dirigido el presupuesto {anio}?</Text>
                        <Stack gap={2}>
                          {notas.map((nota, i) => (
                            <Text key={i} size="xs" c="dimmed">• {nota}</Text>
                          ))}
                        </Stack>
                      </HoverCard.Dropdown>
                    </HoverCard>
                  );
                })}
              </SimpleGrid>
            </Box>
          );
        })()}

        {/* Distribución ejecución por año */}
        {(() => {
          const ppa = accion.presupuesto_por_anio ?? {};
          const epaRaw = accion.presupuesto_ejecutado_por_anio ?? {};
          const totalEjecutado = Number(accion.presupuesto_ejecutado) || 0;
          // Si todos los valores por año son 0 pero hay ejecutado total, asignarlo al año vigente
          const epaAllZero = Object.values(epaRaw).every((v) => Number(v) === 0);
          const epa: Record<string, number> = epaAllZero && totalEjecutado > 0
            ? { ...epaRaw, [String(new Date().getFullYear())]: totalEjecutado }
            : epaRaw;
          // Usar los mismos años que el presupuestal para mostrar consistencia
          const anios = (Object.keys(ppa).length ? Object.keys(ppa) : Object.keys(epa)).sort();
          if (!anios.length) return null;

          const gastoEjec      = Math.max(Number(accion.gasto) || 0, 0);
          const inversionEjec  = Math.max(Number(accion.inversion) || 0, 0);
          const totalEjecBase  = gastoEjec + inversionEjec || Number(accion.presupuesto_ejecutado) || 1;
          const gastoRatio     = gastoEjec / totalEjecBase;
          const inversionRatio = inversionEjec / totalEjecBase;

          return (
            <Box mb="md" onClick={(e) => e.stopPropagation()}>
              <Text size="xs" fw={700} mb={8}>Distribución ejecución por año</Text>
              <SimpleGrid cols={{ base: 2, sm: anios.length }} spacing="sm">
                {anios.map((anio) => {
                  const usaReal          = anio === ANIO_ACTUAL && !!presupuestoReal;
                  const asignado         = usaReal ? presupuestoReal!.presupuesto : Number(ppa[anio] ?? 0);
                  const ejecutado        = usaReal ? presupuestoReal!.ejecutado : Number(epa[anio] ?? 0);
                  const gastoCausado     = usaReal ? presupuestoReal!.ejecutadoGasto : Math.round(ejecutado * gastoRatio);
                  const inversionCausado = usaReal ? presupuestoReal!.ejecutadoInversion : Math.round(ejecutado * inversionRatio);
                  const pct = asignado > 0 ? Math.min(Math.round((ejecutado / asignado) * 100), 100) : 0;
                  const barColor = pct >= 90 ? "#22c55e" : pct >= 50 ? "#f59e0b" : "#3b82f6";
                  return (
                    <Box key={anio} style={{ background: "var(--mantine-color-default-hover)", borderRadius: 14, padding: "12px 10px" }}>
                      <Group justify="space-between" align="center" mb={6}>
                        <Text size="sm" fw={800}>{anio}</Text>
                        <Text size="lg" fw={900} style={{ color: barColor }} lh={1}>{pct}%</Text>
                      </Group>
                      <Box style={{ height: 6, borderRadius: 99, background: "rgba(0,0,0,0.08)", overflow: "hidden", marginBottom: 8 }}>
                        <Box style={{ height: "100%", width: `${pct}%`, background: barColor, borderRadius: 99, transition: "width .4s" }} />
                      </Box>
                      <Group justify="space-between" align="flex-start" gap={2}>
                        <div>
                          <Text size="xs" c="dimmed" lh={1}>Gasto</Text>
                          <Text size="xs" fw={700} c="teal">{formatCOP(gastoCausado)}</Text>
                        </div>
                        <div style={{ textAlign: "center" }}>
                          <Text size="xs" c="dimmed" lh={1}>Inversión</Text>
                          <Text size="xs" fw={700} c="teal">{formatCOP(inversionCausado)}</Text>
                        </div>
                        <div style={{ textAlign: "right" }}>
                          <Text size="xs" c="dimmed" lh={1}>Total</Text>
                          <Text size="xs" fw={700} c="dimmed">{formatCOP(ejecutado)}</Text>
                        </div>
                      </Group>
                    </Box>
                  );
                })}
              </SimpleGrid>
            </Box>
          );
        })()}
        </Collapse>

        {indicadores.length === 0 ? (
          <Paper withBorder radius="lg" p="md" style={{ background: "rgba(124,58,237,0.04)" }} onClick={(e) => e.stopPropagation()}>
            <Text fw={600}>Sin indicadores visibles en esta accion</Text>
            <Text size="sm" c="dimmed" mt={4}>
              Tienes esta accion asociada, pero todavia no hay indicadores vinculados a tu vista.
            </Text>
          </Paper>
        ) : (
          <SimpleGrid cols={{ base: 1, md: 2, xl: 3 }} spacing="md" onClick={(e) => e.stopPropagation()}>
            {indicadores.map((ind) => (
              <MiIndicadorCard
                key={ind._id}
                indicador={ind}
                cortesVigentes={cortesVigentes}
                aniosPdi={aniosPdi}
                anioMeta={anioMeta}
                onUpdated={onUpdated}
                email={email}
                esLider={esLider}
                esResponsable={esResponsable}
                responsablesReporte={responsablesReporte}
              />
            ))}
          </SimpleGrid>
        )}
      </Collapse>
    </Paper>
  );
}

function ProyectoResponsableCard({ vista, cortesVigentes, onUpdated, aniosPdi, anioMeta, onSolicitarCambio, email, fullName, esLiderProyecto = false, esResponsableProyecto = false, esAdmin = false }: {
  vista: ProyectoResponsableView;
  cortesVigentes: CorteVigente[];
  onUpdated: (ind: Indicador) => void;
  aniosPdi: number[];
  anioMeta: number;
  onSolicitarCambio: (entity: CambioEntityContext) => void;
  email: string;
  fullName: string;
  esLiderProyecto?: boolean;
  esResponsableProyecto?: boolean;
  esAdmin?: boolean;
}) {
  // Con rol Responsable los proyectos arrancan contraídos (se despliegan al
  // hacer clic); los demás roles los siguen viendo desplegados.
  const { userRole } = useRole();
  const [openProyecto, setOpenProyecto] = useState(userRole !== "Responsable");
  const [selectedAccionIds, setSelectedAccionIds] = useState<string[]>([]);
  const indicadoresCount = vista.acciones.reduce((acc, item) => acc + item.indicadores.length, 0);
  const indicadoresProyecto = vista.acciones.flatMap((item) => item.indicadores);
  const accionesConAvance = vista.acciones.map((item) => ({
    ...item.accion,
    avance: item.indicadores.length
      ? getWeightedProgress(item.indicadores, (indicador) => getIndicadorAvancePonderado(indicador))
      : Number(item.accion.avance) || 0,
  }));
  const avanceProyecto = accionesConAvance.length
    ? getWeightedProgress(accionesConAvance, (accion) => Number(accion.avance) || 0)
    : Number(vista.proyecto.avance) || 0;
  const semaforoProyecto = getSemaforoByAvance(avanceProyecto);
  const avanceProyectoBarra = Math.min(Math.max(avanceProyecto, 0), 100);
  // El permiso de reportar ahora es por Acción Estratégica (su(s) responsable(s)
  // propios; si la acción no tiene responsables asignados, cae al responsable del
  // proyecto como respaldo — ver puedeReportarAccion).
  const canManagePdi = usePdiManagePermission();
  const indicadoresQuePuedoReportar = !canManagePdi ? [] : esAdmin
    ? indicadoresProyecto
    : vista.acciones
        .filter((item) => puedeReportarAccion(item.accion, vista.proyecto, email, fullName))
        .flatMap((item) => item.indicadores);
  const reportesPendientesProyecto = indicadoresQuePuedoReportar.length
    ? getReportesPendientesAccion(indicadoresQuePuedoReportar, cortesVigentes)
    : [];
  // El responsable del proyecto evalua las acciones que NO reporta el mismo, es decir,
  // aquellas con un lider de accion propio (puedeReportarAccion da false para el).
  const indicadoresQuePuedoEvaluar = !canManagePdi ? [] : esAdmin || esLiderProyecto
    ? indicadoresProyecto
    : esResponsableProyecto
      ? vista.acciones
          .filter((item) => !puedeReportarAccion(item.accion, vista.proyecto, email, fullName))
          .flatMap((item) => item.indicadores)
      : [];
  const evaluacionesPendientesProyecto = indicadoresQuePuedoEvaluar.length
    ? getEvaluacionesPendientesAccion(indicadoresQuePuedoEvaluar)
    : [];
  // Si el usuario no es responsable del proyecto (ni líder/admin), el proyecto solo
  // aparece porque tiene acciones propias dentro de él: se aclara cuáles son.
  const accionesPropiasEnProyectoAjeno =
    esAdmin || esLiderProyecto || proyectoTieneResponsable(vista.proyecto, email, fullName)
      ? []
      : vista.acciones
          .filter((item) => accionTieneResponsablePropio(item.accion, email, fullName))
          .map((item) => item.accion);
  const reportesRechazadosProyecto = reportesPendientesProyecto.filter((r) => r.estado === "Rechazado");
  const reportesPorEnviarProyecto = reportesPendientesProyecto.filter((r) => r.estado !== "Rechazado");

  return (
    <Paper
      withBorder
      radius="xl"
      p="xl"
      shadow="xs"
      style={{ background: "linear-gradient(180deg, rgba(124,58,237,0.04) 0%, rgba(255,255,255,0.96) 28%)", cursor: "pointer", transition: "box-shadow 0.2s" }}
      onMouseEnter={(e) => { e.currentTarget.style.boxShadow = "0 4px 20px rgba(124,58,237,0.28)"; }}
      onMouseLeave={(e) => { e.currentTarget.style.boxShadow = ""; }}
      onClick={() => setOpenProyecto((o) => !o)}
    >
      <Group justify="space-between" align="flex-start" mb={openProyecto ? "lg" : 0}>
        <Group gap="md" align="flex-start" style={{ flex: 1, minWidth: 0 }}>
          <ThemeIcon size={48} radius="xl" color="violet" variant="light">
            <IconListCheck size={24} />
          </ThemeIcon>
          <div style={{ flex: 1, minWidth: 0 }}>
            <Text size="xs" fw={700} c="dimmed">{vista.proyecto.codigo}</Text>
            <Title order={3} style={{ lineHeight: 1.2,  WebkitBackgroundClip: "text", WebkitTextFillColor: "dark", backgroundClip: "text" }}>{vista.proyecto.nombre}</Title>
            <Group gap="md" mt={6} wrap="wrap">
              {Array.isArray(vista.proyecto.responsables) && vista.proyecto.responsables.length > 0 ? (
                <Text size="xs" c="dimmed">
                  {vista.proyecto.responsables.length > 1 ? "Responsables: " : "Responsable: "}
                  <b>{vista.proyecto.responsables.map((r) => r.nombre).join(", ")}</b>
                </Text>
              ) : vista.proyecto.responsable && (
                <Text size="xs" c="dimmed">Responsable: <b>{vista.proyecto.responsable}</b></Text>
              )}
            </Group>
            {accionesPropiasEnProyectoAjeno.length > 0 && (
              <Badge color="gray" variant="light" radius="xl" size="sm" mt={8} style={{ textTransform: "none" }}>
                Apareces aquí solo como responsable de {pluralizeCount(accionesPropiasEnProyectoAjeno.length, "la acción", "las acciones")}{" "}
                {accionesPropiasEnProyectoAjeno.map((a) => a.codigo).join(", ")}
              </Badge>
            )}
            {(reportesRechazadosProyecto.length > 0 || reportesPorEnviarProyecto.length > 0 || evaluacionesPendientesProyecto.length > 0) && (
              <Group gap={6} mt={10} wrap="wrap">
                {reportesRechazadosProyecto.length > 0 && (
                  <Badge color="red" variant="filled" radius="xl" size="sm" leftSection={<IconFlag size={10} />}>
                    Corregir {reportesRechazadosProyecto.length} {pluralizeCount(reportesRechazadosProyecto.length, "reporte", "reportes")}
                    {formatIndicadoresPendientes(reportesRechazadosProyecto) ? ` · ${formatIndicadoresPendientes(reportesRechazadosProyecto)}` : ""}
                    {formatCortesPendientes(reportesRechazadosProyecto) ? ` · ${formatCortesPendientes(reportesRechazadosProyecto)}` : ""}
                  </Badge>
                )}
                {reportesPorEnviarProyecto.length > 0 && (
                  <Badge color="orange" variant="filled" radius="xl" size="sm" leftSection={<IconFlag size={10} />}>
                    Reportar {reportesPorEnviarProyecto.length} {pluralizeCount(reportesPorEnviarProyecto.length, "indicador", "indicadores")}
                    {formatIndicadoresPendientes(reportesPorEnviarProyecto) ? ` · ${formatIndicadoresPendientes(reportesPorEnviarProyecto)}` : ""}
                    {formatCortesPendientes(reportesPorEnviarProyecto) ? ` · ${formatCortesPendientes(reportesPorEnviarProyecto)}` : ""}
                  </Badge>
                )}
                {evaluacionesPendientesProyecto.length > 0 && (
                  <Badge color="teal" variant="filled" radius="xl" size="sm" leftSection={<IconFlag size={10} />}>
                    Evaluar {evaluacionesPendientesProyecto.length} {pluralizeCount(evaluacionesPendientesProyecto.length, "reporte", "reportes")}
                    {formatIndicadoresPendientes(evaluacionesPendientesProyecto) ? ` · ${formatIndicadoresPendientes(evaluacionesPendientesProyecto)}` : ""}
                    {formatCortesPendientes(evaluacionesPendientesProyecto) ? ` · ${formatCortesPendientes(evaluacionesPendientesProyecto)}` : ""}
                  </Badge>
                )}
              </Group>
            )}
          </div>
        </Group>
        <Group gap="sm" align="center">
          <Badge color={SEMAFORO_COLOR[semaforoProyecto]} variant="light" radius="xl" size="lg">
            {SEMAFORO_LABEL[semaforoProyecto]}
          </Badge>
        </Group>
      </Group>

      <Collapse in={openProyecto}>
        {(() => {
          const anioActual = new Date().getFullYear().toString();
          const presupuestoAnioActual = vista.acciones.reduce((sum, item) => {
            const val = item.accion.presupuesto_por_anio?.[anioActual] ?? 0;
            return sum + Number(val);
          }, 0);
          const stats = [
            { label: "Avance", value: `${avanceProyecto}%` },
            { label: "Acciones", value: vista.acciones.length },
            { label: "Indicadores", value: indicadoresCount },
            { label: "Presupuesto 2026–2029", value: formatCOP(vista.proyecto.presupuesto) },
            ...(presupuestoAnioActual > 0 ? [{ label: `Presupuesto ${anioActual}`, value: formatCOP(presupuestoAnioActual) }] : []),
          ];
          return (
            <SimpleGrid cols={{ base: 2, sm: Math.min(stats.length, 5) as 2|3|4|5 }} spacing="sm" mb="lg">
              {stats.map((item) => (
                <Box
                  key={item.label}
                  style={{
                    textAlign: "center",
                    background: "rgba(255,255,255,0.82)",
                    border: "1px solid rgba(124,58,237,0.08)",
                    borderRadius: 16,
                    padding: "12px 8px",
                  }}
                >
                  <Text fw={800} size="1.2rem" lh={1}>{item.value}</Text>
                  <Text size="xs" c="dimmed" mt={4}>{item.label}</Text>
                </Box>
              ))}
            </SimpleGrid>
          );
        })()}

        <Box mb="lg">
          <Group justify="space-between" mb={6}>
            <Text size="xs" c="dimmed">Avance del proyecto</Text>
            <Text size="xs" fw={700}>{avanceProyecto}%</Text>
          </Group>
          <Progress value={avanceProyectoBarra} color={getProgressColor(avanceProyecto)} size="md" radius="xl" />
        </Box>

        {vista.acciones.length === 0 ? (
          <Paper withBorder radius="lg" p="md">
            <Text fw={600}>No hay acciones visibles en este proyecto</Text>
            <Text size="sm" c="dimmed" mt={4}>
              El proyecto esta asociado a tu vista, pero aun no tiene acciones o indicadores asignados para mostrar aqui.
            </Text>
          </Paper>
        ) : (
          <>
            {vista.acciones.length > 1 && (
              <Box mb="md" onClick={(e) => e.stopPropagation()}>
                <MultiSelect
                  label="Filtrar por acción estratégica"
                  placeholder={selectedAccionIds.length ? undefined : "Todas las acciones"}
                  size="xs"
                  searchable
                  clearable
                  data={vista.acciones.map((item) => ({
                    value: item.accion._id,
                    label: `${item.accion.codigo} · ${item.accion.nombre}`,
                  }))}
                  value={selectedAccionIds}
                  onChange={setSelectedAccionIds}
                />
              </Box>
            )}
            {(vista.acciones.length === 1 || selectedAccionIds.length > 0) && (
              <Stack gap="lg">
                {vista.acciones
                  .filter((item) => vista.acciones.length === 1 || selectedAccionIds.includes(item.accion._id))
                  .map((item) => {
                    const esResponsableAccion = canManagePdi && (esAdmin || puedeReportarAccion(item.accion, vista.proyecto, email, fullName));
                    // El responsable del proyecto evalua esta accion cuando no es el mismo
                    // quien la reporta (es decir, la accion tiene su propio lider asignado).
                    const esEvaluadorAccion = canManagePdi && (esLiderProyecto || esAdmin || (esResponsableProyecto && !esResponsableAccion));
                    return (
                      <AccionResponsableCard
                        key={item.accion._id}
                        accion={item.accion}
                        indicadores={item.indicadores}
                        cortesVigentes={cortesVigentes}
                        aniosPdi={aniosPdi}
                        anioMeta={anioMeta}
                        onUpdated={onUpdated}
                        onSolicitarCambio={onSolicitarCambio}
                        email={email}
                        esLider={esEvaluadorAccion}
                        esResponsable={esResponsableAccion}
                        canManage={canManagePdi && (esLiderProyecto || esResponsableProyecto || esResponsableAccion)}
                      />
                    );
                  })}
              </Stack>
            )}
          </>
        )}
      </Collapse>
    </Paper>
  );
}

// ── Panel de avales pendientes (vista del lider) ──────────────────────────
function AvalesPendientesPanel({ liderEmail, onAvalDone }: { liderEmail: string; onAvalDone: () => void }) {
  const [avales, setAvales] = useState<RespuestaFormularioAval[]>([]);
  const [loading, setLoading] = useState(true);
  const [comentarios, setComentarios] = useState<Record<string, string>>({});
  const [razonesSeleccionadas, setRazonesSeleccionadas] = useState<Record<string, string[]>>({});
  const [otrosCuales, setOtrosCuales] = useState<Record<string, string>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [razonesDisponibles, setRazonesDisponibles] = useState<{ value: string; label: string }[]>([]);

  useEffect(() => {
    if (!liderEmail) return;
    setLoading(true);
    axios.get(PDI_ROUTES.formularioRespuestasPendientesAval(), { params: { lider_email: liderEmail } })
      .then((r) => setAvales(r.data))
      .catch(() => {})
      .finally(() => setLoading(false));
    axios.get(PDI_ROUTES.razonesRechazo())
      .then(r => setRazonesDisponibles([
        ...r.data.map((x: any) => ({ value: x.texto, label: x.texto })),
        { value: "Otro", label: "Otro ¿Cuál?" },
      ]))
      .catch(() => {});
  }, [liderEmail]);

  const handleAval = async (respuesta: RespuestaFormularioAval, estado_aval: "Aprobado" | "Rechazado") => {
    const formId = typeof respuesta.formulario_id === "string"
      ? respuesta.formulario_id
      : (respuesta.formulario_id as any)._id;

    if (estado_aval === "Rechazado") {
      const razones = razonesSeleccionadas[respuesta._id] ?? [];
      if (razones.length === 0) {
        showNotification({ title: "Falta información", message: "Selecciona al menos una razón de rechazo", color: "orange" });
        return;
      }
      if (razones.includes("Otro") && !(otrosCuales[respuesta._id] ?? "").trim()) {
        showNotification({ title: "Falta información", message: "Especifica el campo \"Otro ¿Cuál?\"", color: "orange" });
        return;
      }
    }

    setSavingId(respuesta._id);
    try {
      const razones = razonesSeleccionadas[respuesta._id] ?? [];
      await axios.put(PDI_ROUTES.formularioAval(formId, respuesta._id), {
        estado_aval,
        aval_por: liderEmail,
        aval_comentario: comentarios[respuesta._id] ?? "",
        aval_razones: razones,
        aval_otro_cual: razones.includes("Otro") ? (otrosCuales[respuesta._id] ?? "") : "",
      });
      setAvales((prev) => prev.filter((a) => a._id !== respuesta._id));
      showNotification({ title: estado_aval, message: `Formulario ${estado_aval.toLowerCase()} correctamente`, color: estado_aval === "Aprobado" ? "teal" : "red" });
      onAvalDone();
    } catch {
      showNotification({ title: "Error", message: "No se pudo guardar el aval", color: "red" });
    } finally {
      setSavingId(null);
    }
  };

  if (loading) return <Center py="md"><Loader size="sm" /></Center>;
  if (avales.length === 0) return null;

  const formularioNombre = (r: RespuestaFormularioAval) =>
    typeof r.formulario_id === "string" ? "Formulario" : (r.formulario_id as any).nombre ?? "Formulario";
  const indicadorNombre = (r: RespuestaFormularioAval) =>
    !r.indicador_id ? "—" : typeof r.indicador_id === "string" ? r.indicador_id : `${(r.indicador_id as any).codigo} · ${(r.indicador_id as any).nombre}`;
  const getCampos = (r: RespuestaFormularioAval): any[] =>
    typeof r.formulario_id === "string" ? [] : (r.formulario_id as any).campos ?? [];

  return (
    <Paper withBorder radius="xl" p="xl" mb="xl"
      style={{ borderLeft: "4px solid #7c3aed", background: "linear-gradient(135deg, rgba(124,58,237,0.06) 0%, rgba(255,255,255,0.98) 100%)" }}>
      <Group gap={10} mb="lg">
        <ThemeIcon size={38} radius="xl" color="violet" variant="light">
          <IconShieldCheck size={20} />
        </ThemeIcon>
        <div>
          <Text fw={800} size="lg">Formularios pendientes de aval</Text>
          <Text size="xs" c="dimmed">Como líder del macroproyecto, debes revisar y avalar estos formularios enviados por responsables.</Text>
        </div>
        <Badge color="violet" variant="filled" radius="xl" ml="auto">{avales.length}</Badge>
      </Group>

      <Stack gap="md">
        {avales.map((r) => {
          const expanded = expandedId === r._id;
          const campos = getCampos(r);
          return (
            <Paper key={r._id} withBorder radius="lg" p="md" style={{ background: "rgba(255,255,255,0.95)" }}>
              <Group justify="space-between" align="flex-start" mb="sm" wrap="nowrap">
                <div style={{ flex: 1, minWidth: 0 }}>
                  <Text fw={700} size="sm">{formularioNombre(r)}</Text>
                  <Text size="xs" c="dimmed">Indicador: <b>{indicadorNombre(r)}</b></Text>
                  <Text size="xs" c="dimmed">Enviado por: <b>{r.respondido_por}</b> · Corte: <b>{r.corte}</b></Text>
                  {r.fecha_envio && (
                    <Text size="xs" c="dimmed">Fecha envío: {new Date(r.fecha_envio).toLocaleDateString("es-CO")}</Text>
                  )}
                </div>
                <Button
                  size="xs" variant="subtle" color="violet"
                  rightSection={expanded ? <IconChevronUp size={13} /> : <IconChevronDown size={13} />}
                  onClick={() => setExpandedId(expanded ? null : r._id)}
                >
                  {expanded ? "Ocultar" : "Ver respuestas"}
                </Button>
              </Group>

              {expanded && (
                <Stack gap="sm" mb="md">
                  {r.respuestas.length === 0 ? (
                    <Text size="xs" c="dimmed">Sin respuestas registradas</Text>
                  ) : r.respuestas.map((resp, i) => (
                    <Paper key={i} withBorder radius="md" p="sm" style={{ background: "rgba(248,245,255,0.8)" }}>
                      <Text size="xs" fw={700} mb={4}>{resp.etiqueta}</Text>
                      {resp.tipo === "texto_largo"
                        ? <Text size="sm" style={{ whiteSpace: "pre-wrap" }}>{resp.valor_texto || <span style={{ color: "#aaa" }}>Sin respuesta</span>}</Text>
                        : resp.url
                          ? <Button size="xs" variant="light" color="blue" component="a" href={resp.url} target="_blank" leftSection={<IconFileTypePdf size={13} />}>
                              {resp.nombre_original || "Ver archivo"}
                            </Button>
                          : <Text size="xs" c="dimmed">Sin archivo</Text>
                      }
                    </Paper>
                  ))}
                </Stack>
              )}

              {razonesDisponibles.length > 1 && (
                <Stack gap={6} mb="sm">
                  <MultiSelect
                    size="xs"
                    label="Razones de rechazo"
                    placeholder="Selecciona una o varias razones..."
                    data={razonesDisponibles}
                    value={razonesSeleccionadas[r._id] ?? []}
                    onChange={vals => {
                      setRazonesSeleccionadas(prev => ({ ...prev, [r._id]: vals }));
                      if (!vals.includes("Otro")) setOtrosCuales(prev => ({ ...prev, [r._id]: "" }));
                    }}
                    clearable
                  />
                  {(razonesSeleccionadas[r._id] ?? []).includes("Otro") && (
                    <TextInput
                      size="xs"
                      placeholder="Especifica..."
                      value={otrosCuales[r._id] ?? ""}
                      onChange={e => setOtrosCuales(prev => ({ ...prev, [r._id]: e.currentTarget.value }))}
                    />
                  )}
                </Stack>
              )}
              <Textarea
                placeholder="Comentario adicional para el responsable (opcional)..."
                value={comentarios[r._id] ?? ""}
                onChange={(e) => setComentarios((prev) => ({ ...prev, [r._id]: e.currentTarget.value }))}
                rows={2}
                radius="md"
                mb="sm"
                size="xs"
              />
              <Group gap="sm" justify="flex-end">
                <Button size="xs" color="red" variant="light" radius="xl"
                  loading={savingId === r._id}
                  leftSection={<IconX size={13} />}
                  onClick={() => handleAval(r, "Rechazado")}>
                  Rechazar
                </Button>
                <Button size="xs" color="teal" radius="xl"
                  loading={savingId === r._id}
                  leftSection={<IconCheck size={13} />}
                  onClick={() => handleAval(r, "Aprobado")}>
                  Aprobar
                </Button>
              </Group>
            </Paper>
          );
        })}
      </Stack>
    </Paper>
  );
}

// ── Componentes de informes para el líder ────────────────────────────────────

function semaforoColorInforme(avance: number) {
  if (avance >= 90) return "teal";
  if (avance >= 60) return "yellow";
  return "red";
}

function FilaProyectoInforme({ proyecto, corte }: { proyecto: ProyectoInforme; corte: string }) {
  const [abierto, setAbierto] = useState(false);
  const [loading, setLoading] = useState(false);
  const [driveLink, setDriveLink] = useState<string | null>(proyecto.informe_drive_web_view_link);

  const generar = async () => {
    setLoading(true);
    try {
      const params = corte ? { params: { corte } } : {};
      const { data } = await axios.get(PDI_ROUTES.informeProyecto(proyecto._id), params);
      const link = data.drive_web_view_link || data.url;
      setDriveLink(link);
      window.open(link, "_blank");
      showNotification({ title: "Informe generado", message: proyecto.nombre, color: "teal" });
    } catch {
      showNotification({ title: "Error", message: "No se pudo generar el informe", color: "red" });
    } finally {
      setLoading(false);
    }
  };

  return (
    <Paper withBorder radius="lg" p="sm" style={{ background: "rgba(248,250,252,0.9)" }}>
      <Group justify="space-between" wrap="nowrap" mb={abierto ? "xs" : 0}>
        <Group gap={8} style={{ flex: 1, minWidth: 0 }} wrap="nowrap">
          <ActionIcon variant="subtle" size="sm" onClick={() => setAbierto(v => !v)}>
            {abierto ? <IconChevronDown size={15} /> : <IconChevronRight size={15} />}
          </ActionIcon>
          <Box style={{ flex: 1, minWidth: 0 }}>
            <Group gap={8} mb={4}>
              <Text size="xs" c="dimmed" fw={600}>{proyecto.codigo}</Text>
              <Badge size="xs" color={semaforoColorInforme(proyecto.avance)} variant="light">{formatNumeroEs(proyecto.avance)}%</Badge>
              <Badge size="xs" variant="dot" color="blue">{proyecto.acciones.length} acción{proyecto.acciones.length !== 1 ? "es" : ""}</Badge>
            </Group>
            <Text fw={600} size="sm" truncate="end">{proyecto.nombre}</Text>
            {Array.isArray(proyecto.responsables) && proyecto.responsables.length > 0 ? (
              <Text size="xs" c="dimmed">
                {proyecto.responsables.length > 1 ? "Responsables: " : "Responsable: "}
                {proyecto.responsables.map((r) => r.nombre).join(", ")}
              </Text>
            ) : proyecto.responsable && <Text size="xs" c="dimmed">Responsable: {proyecto.responsable}</Text>}
            <Progress value={proyecto.avance} color={semaforoColorInforme(proyecto.avance)} size="xs" radius="xl" mt={6} />
          </Box>
        </Group>
        <Group gap={6} wrap="nowrap">
          {driveLink && (
            <ActionIcon component="a" href={driveLink} target="_blank" variant="subtle" color="teal" size="sm" title="Ver en Drive">
              <IconBrandGoogleDrive size={16} />
            </ActionIcon>
          )}
          <Button size="xs" variant="light" color="violet" radius="xl" loading={loading}
            leftSection={<IconFileWord size={13} />} onClick={generar}>
            {driveLink ? "Regenerar" : "Generar informe"}
          </Button>
        </Group>
      </Group>
      <Collapse in={abierto}>
        {proyecto.acciones.length === 0 ? (
          <Text size="sm" c="dimmed" ta="center" py="xs">Sin acciones</Text>
        ) : (
          <Stack gap={6} mt="xs" pl="lg">
            {proyecto.acciones.map((a) => (
              <Paper key={a._id} withBorder radius="md" p="xs" style={{ background: "#fff" }}>
                <Group justify="space-between" wrap="nowrap">
                  <Box style={{ flex: 1, minWidth: 0 }}>
                    <Group gap={6} mb={2}>
                      <Text size="xs" c="dimmed" fw={700}>{a.codigo}</Text>
                      <Badge size="xs" color={semaforoColorInforme(a.avance)} variant="light">{formatNumeroEs(a.avance)}%</Badge>
                    </Group>
                    <Text size="sm" fw={600} truncate="end">{a.nombre}</Text>
                    {a.responsable && <Text size="xs" c="dimmed">{a.responsable}</Text>}
                  </Box>
                </Group>
              </Paper>
            ))}
          </Stack>
        )}
      </Collapse>
    </Paper>
  );
}

function FilaMacroInforme({ macro, corte }: { macro: MacroInforme; corte: string }) {
  const [abierto, setAbierto] = useState(true);
  const [loading, setLoading] = useState(false);
  const [driveLink, setDriveLink] = useState<string | null>(macro.informe_drive_web_view_link);

  const generar = async () => {
    setLoading(true);
    try {
      const params = corte ? { params: { corte } } : {};
      const { data } = await axios.get(PDI_ROUTES.informeMacro(macro._id), params);
      const link = data.drive_web_view_link || data.url;
      setDriveLink(link);
      window.open(link, "_blank");
      showNotification({ title: "Informe de macroproyecto generado", message: macro.nombre, color: "teal" });
    } catch {
      showNotification({ title: "Error", message: "No se pudo generar el informe", color: "red" });
    } finally {
      setLoading(false);
    }
  };

  return (
    <Paper withBorder radius="xl" p="md" style={{ borderColor: "rgba(124,58,237,0.25)", background: "rgba(124,58,237,0.03)" }}>
      <Group justify="space-between" wrap="nowrap" mb={abierto ? "md" : 0}>
        <Group gap={10} style={{ flex: 1, minWidth: 0 }} wrap="nowrap">
          <ActionIcon variant="subtle" size="md" color="violet" onClick={() => setAbierto(v => !v)}>
            {abierto ? <IconChevronDown size={16} /> : <IconChevronRight size={16} />}
          </ActionIcon>
          <Box style={{ flex: 1, minWidth: 0 }}>
            <Group gap={8} mb={4}>
              <Text size="sm" c="violet" fw={800}>{macro.codigo}</Text>
              <Badge size="sm" color={semaforoColorInforme(macro.avance)} variant="light">{formatNumeroEs(macro.avance)}%</Badge>
              <Badge size="xs" variant="dot" color="violet">{macro.proyectos.length} proyecto{macro.proyectos.length !== 1 ? "s" : ""}</Badge>
            </Group>
            <Text fw={700} size="md" truncate="end">{macro.nombre}</Text>
            <Progress value={macro.avance} color={semaforoColorInforme(macro.avance)} size="sm" radius="xl" mt={6} />
          </Box>
        </Group>
        <Group gap={6} wrap="nowrap">
          {driveLink && (
            <ActionIcon component="a" href={driveLink} target="_blank" variant="subtle" color="teal" size="sm" title="Ver informe en Drive">
              <IconBrandGoogleDrive size={16} />
            </ActionIcon>
          )}
          <Button size="sm" variant="light" color="violet" radius="xl" loading={loading}
            leftSection={<IconFileWord size={14} />} onClick={generar}>
            {driveLink ? "Regenerar informe macro" : "Generar informe macro"}
          </Button>
        </Group>
      </Group>
      <Collapse in={abierto}>
        {macro.proyectos.length === 0 ? (
          <Text size="sm" c="dimmed" ta="center" py="xs">Sin proyectos</Text>
        ) : (
          <Stack gap="xs">
            {macro.proyectos.map((p) => (
              <FilaProyectoInforme key={p._id} proyecto={p} corte={corte} />
            ))}
          </Stack>
        )}
      </Collapse>
    </Paper>
  );
}

export default function MisIndicadoresPage() {
  const router = useRouter();
  const { data: session, status } = useSession();
  const { userRole } = useRole();
  const { config } = usePdiConfig();
  // "pdi" es la llave de Administrador; Responsable tiene su propia llave
  // separada ("pdiResponsable") aunque comparta la misma página.
  const canManagePdi = usePdiManagePermission();
  // Quien está asignado en el PDI gestiona SUS proyectos aunque su rol/perfil
  // no dé el módulo: los botones igual exigen que sea responsable o líder de
  // ese proyecto en particular (esResponsableProyecto / esLiderProyecto).
  const { soloMisProyectos } = usePdiAccess();
  const [proyectosVista, setProyectosVista] = useState<ProyectoResponsableView[]>([]);
  const [loading, setLoading] = useState(true);
  const [cortesVigentes, setCortesVigentes] = useState<CorteVigente[]>([]);
  const [cambioModalAbierto, setCambioModalAbierto] = useState(false);
  const [cambioEntity, setCambioEntity] = useState<CambioEntityContext | null>(null);
  const [macroIdsLiderados, setMacroIdsLiderados] = useState<Set<string>>(new Set());
  const [macroNombresLiderados, setMacroNombresLiderados] = useState<string[]>([]);
  const [userFullName, setUserFullName] = useState("");
  const [busquedaProyecto, setBusquedaProyecto] = usePersistentSearch("busquedaProyecto");
  const [informesMacros, setInformesMacros] = useState<MacroInforme[]>([]);
  const [loadingInformes, setLoadingInformes] = useState(false);
  const [corteInformes, setCorteInformes] = useState("");

  useEffect(() => {
    if (status !== "authenticated" || !session?.user?.email) return;
    const email = (session.user.email ?? "").toLowerCase().trim();

    Promise.all([
      axios.get(PDI_ROUTES.macroproyectos()),
      axios.get(PDI_ROUTES.indicadores()),
      axios.get(PDI_ROUTES.acciones()),
      axios.get(PDI_ROUTES.proyectos()),
      axios.get(`${process.env.NEXT_PUBLIC_API_URL}/users?email=${encodeURIComponent(email)}`),
      axios.get(PDI_ROUTES.cortesVigentes())
        .then(r => r.data.length ? r : axios.get(PDI_ROUTES.cortesActivos())),
    ])
      .then(([resMacros, resInd, resAcc, resProy, resUser, resCortes]) => {
        const todosMacros: Array<{ _id: string; codigo: string; nombre: string; lider?: string; lideres?: Array<{ nombre: string; email: string }> }> = resMacros.data;
        const todosIndicadores: Indicador[] = resInd.data;
        const todasAcciones: Accion[] = resAcc.data;
        const todosProyectos: Proyecto[] = resProy.data;
        const fullName = (resUser.data?.full_name ?? "").toLowerCase().trim();

        const accionesById = new Map(todasAcciones.map((accion) => [accion._id, accion]));
        const proyectosById = new Map(todosProyectos.map((proyecto) => [proyecto._id, proyecto]));
        const macrosById = new Map(todosMacros.map((macro) => [macro._id, macro]));
        const macroIdsSet = new Set(
          todosMacros
            .filter((macro) => {
              // Verificar en formato nuevo (array lideres)
              if (macro.lideres && Array.isArray(macro.lideres)) {
                if (macro.lideres.some(l => 
                  matchesUserResponsable(email, fullName, l.nombre) || 
                  (l.email && l.email.toLowerCase().trim() === email.toLowerCase().trim())
                )) {
                  return true;
                }
              }
              // Fallback a formato legacy
              return matchesUserResponsable(email, fullName, macro.lider);
            })
            .map((macro) => macro._id)
        );
        const macroNombres = todosMacros
          .filter((macro) => {
            // Verificar en formato nuevo (array lideres)
            if (macro.lideres && Array.isArray(macro.lideres)) {
              if (macro.lideres.some(l => 
                matchesUserResponsable(email, fullName, l.nombre) || 
                (l.email && l.email.toLowerCase().trim() === email.toLowerCase().trim())
              )) {
                return true;
              }
            }
            // Fallback a formato legacy
            return matchesUserResponsable(email, fullName, macro.lider);
          })
          .map((macro) => macro.nombre)
          .filter(Boolean);
        setMacroIdsLiderados(macroIdsSet);
        setMacroNombresLiderados(macroNombres);
        setUserFullName(fullName);

        const indicadoresRelacionados = todosIndicadores
          .filter((indicador) => {
            const accion = accionesById.get(getAccionId(indicador) ?? "");
            const proyecto = accion?.proyecto_id?._id ? proyectosById.get(accion.proyecto_id._id) : undefined;
            const macro = proyecto?.macroproyecto_id?._id ? macrosById.get(proyecto.macroproyecto_id._id) : undefined;

            return (
              matchesUserResponsable(email, fullName, indicador.responsable, indicador.responsable_email) ||
              (accion && accionTieneResponsablePropio(accion, email, fullName)) ||
              (proyecto && proyectoTieneResponsable(proyecto, email, fullName)) ||
              (macro && macroIdsSet.has(macro._id))
            );
          })
          .sort(sortByCodigo);

        const accionesRelacionadas = todasAcciones
          .filter((accion) => {
            const proyecto = accion.proyecto_id?._id ? proyectosById.get(accion.proyecto_id._id) : undefined;
            const macro = proyecto?.macroproyecto_id?._id ? macrosById.get(proyecto.macroproyecto_id._id) : undefined;
            const tieneIndicadores = indicadoresRelacionados.some((indicador) => getAccionId(indicador) === accion._id);

            return (
              tieneIndicadores ||
              accionTieneResponsablePropio(accion, email, fullName) ||
              (proyecto && proyectoTieneResponsable(proyecto, email, fullName)) ||
              (macro && macroIdsSet.has(macro._id))
            );
          })
          .sort(sortByCodigo);

        const proyectosRelacionados = todosProyectos
          .filter((proyecto) => {
            const tieneAcciones = accionesRelacionadas.some((accion) => accion.proyecto_id?._id === proyecto._id);
            const tieneIndicadores = indicadoresRelacionados.some((indicador) => {
              const accion = accionesById.get(getAccionId(indicador) ?? "");
              return accion?.proyecto_id?._id === proyecto._id;
            });

            return (
              tieneAcciones ||
              tieneIndicadores ||
              proyectoTieneResponsable(proyecto, email, fullName) ||
              macroIdsSet.has(proyecto.macroproyecto_id?._id)
            );
          })
          .sort(sortByCodigo);

        const vista: ProyectoResponsableView[] = proyectosRelacionados.map((proyecto) => ({
          proyecto,
          acciones: accionesRelacionadas
            .filter((accion) => accion.proyecto_id?._id === proyecto._id)
            .map((accion) => ({
              accion,
              indicadores: indicadoresRelacionados
                .filter((indicador) => getAccionId(indicador) === accion._id)
                .sort(sortByCodigo),
            })),
        }));

        setProyectosVista(vista);
        setCortesVigentes(resCortes.data);
      })
      .catch((e) => console.error(e))
      .finally(() => setLoading(false));
  }, [status, session]);

  useEffect(() => {
    if (macroIdsLiderados.size === 0) return;
    setLoadingInformes(true);
    axios.get(PDI_ROUTES.informesLista())
      .then((res) => {
        const todos: MacroInforme[] = res.data || [];
        setInformesMacros(todos.filter((m) => macroIdsLiderados.has(m._id)));
      })
      .catch(() => {})
      .finally(() => setLoadingInformes(false));
  }, [macroIdsLiderados]);

  const indicadores = proyectosVista.flatMap((proyecto) => proyecto.acciones.flatMap((accion) => accion.indicadores));
  const acciones = proyectosVista.flatMap((proyecto) => proyecto.acciones.map((accion) => accion.accion));
  const cortesVigentesNombres = new Set(cortesVigentes.map(c => c.nombre.trim().toUpperCase()));
  const alertas = indicadores.filter((indicador) => {
    const tieneCorteActivo = (indicador.periodos ?? []).some(
      p => cortesVigentesNombres.has((p.periodo ?? "").trim().toUpperCase())
    );
    return tieneCorteActivo && (indicador.semaforo === "rojo" || indicador.semaforo === "amarillo");
  }).length;
  const requesterName =
    (session?.user as { full_name?: string } | undefined)?.full_name ||
    session?.user?.name ||
    session?.user?.email ||
    "Responsable PDI";
  const requesterEmail = session?.user?.email ?? "";
  const admin = userRole === "Administrador";

  const isLider = macroIdsLiderados.size > 0;
  const macroLiderLabel = macroNombresLiderados.length === 1
    ? macroNombresLiderados[0]
    : macroNombresLiderados.length > 1
    ? `${macroNombresLiderados[0]} y ${macroNombresLiderados.length - 1} mas`
    : "Macroproyecto";
  // "Proyectos a cargo" solo cuenta proyectos donde el usuario ES el responsable del
  // proyecto; un proyecto que aparece en proyectosVista solo porque el usuario lidera
  // una accion dentro de el no cuenta como proyecto a su cargo.
  const proyectosACargoCount = proyectosVista.filter(v =>
    proyectoTieneResponsable(v.proyecto, requesterEmail, userFullName)
  ).length;
  const isDirectlyResponsable = proyectosACargoCount > 0;

  const pageTitle = isLider && !isDirectlyResponsable
    ? "Mi Macroproyecto PDI"
    : isLider
    ? "Mi PDI"
    : "Mis Proyectos en el PDI";

  const statCards = isLider
    ? [
        { label: "Macroproyectos que lidero", value: macroIdsLiderados.size, color: "violet", icon: <IconListCheck size={22} /> },
        { label: "Proyectos a cargo", value: proyectosACargoCount, color: "blue", icon: <IconTrendingUp size={22} /> },
        { label: "Indicadores para evaluar", value: indicadores.length, color: "green", icon: <IconTarget size={22} /> },
        { label: "Indicadores próximos a reporte", value: alertas, color: "red", icon: <IconFlag size={22} /> },
      ]
    : [
        { label: "Mis proyectos", value: proyectosACargoCount, color: "violet", icon: <IconListCheck size={22} /> },
        { label: "Mis acciones", value: acciones.length, color: "blue", icon: <IconTrendingUp size={22} /> },
        { label: "Mis indicadores", value: indicadores.length, color: "green", icon: <IconTarget size={22} /> },
        { label: "Indicadores próximos a reporte", value: alertas, color: "red", icon: <IconFlag size={22} /> },
      ];

  const handleIndicadorUpdated = (updated: Indicador) => {
    setProyectosVista((prev) =>
      prev.map((proyectoVista) => ({
        ...proyectoVista,
        acciones: proyectoVista.acciones.map((accionVista) => ({
          ...accionVista,
          indicadores: accionVista.indicadores.map((indicador) => indicador._id === updated._id ? updated : indicador),
        })),
      }))
    );
  };

  const unifiedStatCards = [
    { label: "Proyectos a cargo", value: proyectosACargoCount, color: "violet", icon: <IconListCheck size={22} /> },
    { label: "Acciones", value: acciones.length, color: "blue", icon: <IconTrendingUp size={22} /> },
    { label: "Indicadores", value: indicadores.length, color: "green", icon: <IconTarget size={22} /> },
    { label: "Indicadores próximos a reporte", value: alertas, color: "red", icon: <IconFlag size={22} /> },
  ];

  const handleSolicitarCambio = (entity: CambioEntityContext) => {
    if (!canManagePdi) return;
    setCambioEntity(entity);
    setCambioModalAbierto(true);
  };

  return (
    <div style={{ display: "flex", minHeight: "100vh" }}>
    <PdiSidebar />
    <div style={{ flex: 1, overflow: "auto", minWidth: 0 }}>
    <Container size="xl" py="xl">
      <Group mb="lg" justify="space-between">
        <Group gap={10}>
          {/* Quien entra solo por asignación no tiene el resto del módulo PDI: vuelve al inicio. */}
          <ActionIcon variant="subtle" onClick={() => router.push(soloMisProyectos ? "/dashboard" : "/pdi-modulo")}>
            <IconArrowLeft size={18} />
          </ActionIcon>
          <ThemeIcon size={40} radius="xl" color="violet" variant="light">
            <IconTarget size={22} />
          </ThemeIcon>
          <div>
            {loading ? <Skeleton height={28} width={200} mb={6} /> : <Title order={2} style={{ WebkitBackgroundClip: "text", WebkitTextFillColor: "dark", backgroundClip: "text" }}>{pageTitle}</Title>}
            <Text size="xs" c="dimmed">{config.nombre} - {formatAnioRange(config.anio_inicio, config.anio_fin)}</Text>
          </div>
        </Group>
      </Group>

      <Divider mb="lg" />

      {isLider && (
        <Paper
          withBorder
          radius="xl"
          p="md"
          mb="lg"
          style={{
            background: "rgba(20,184,166,0.06)",
            borderColor: "rgba(13,148,136,0.28)",
          }}
        >
          <Group gap="sm" wrap="wrap">
            <ThemeIcon size={38} radius="xl" color="teal" variant="light">
              <IconShieldCheck size={20} />
            </ThemeIcon>
            <div>
              <Text fw={800} c="teal.7">
                {macroLiderLabel} · Líder del macroproyecto
              </Text>
            </div>
          </Group>
        </Paper>
      )}

      <SimpleGrid cols={{ base: 2, sm: 4 }} mb="xl">
        {loading
          ? Array.from({ length: 4 }).map((_, i) => (
              <Paper key={i} withBorder radius="lg" p="lg" shadow="xs">
                <Group justify="space-between" align="flex-start" mb="sm">
                  <Skeleton height={58} width={48} radius="xl" />
                  <Skeleton height={40} width={46} radius="xl" />
                </Group>
                <Skeleton height={22} width="60%" mb={8} />
                <Skeleton height={46} width="40%" />
              </Paper>
            ))
          : unifiedStatCards.map((s) => (
              <Paper key={s.label} withBorder radius="lg" p="lg" shadow="xs">
                <Group justify="space-between" align="flex-start" mb="sm">
                  <ThemeIcon size={48} radius="xl" color={s.color} variant="light">
                    {s.icon}
                  </ThemeIcon>
                  <Badge color={s.color} variant="light" size="sm" radius="xl">PDI</Badge>
                </Group>
                <Text size="xs" c="dimmed" mb={2}>{s.label}</Text>
                <Text size="1.8rem" fw={800} lh={1}>{s.value}</Text>
              </Paper>
            ))
        }
      </SimpleGrid>

      {cortesVigentes.length > 0 && (
        <Paper withBorder radius="xl" p="lg" mb="md" style={{ borderColor: "rgba(124,58,237,0.25)", background: "rgba(124,58,237,0.04)" }}>
          <Text size="sm" fw={700} c="violet" ta="center" mb="sm">Periodos de reporte abiertos</Text>
          <Group gap="md" justify="center" wrap="wrap">
            {cortesVigentes.map((c) => {
              const fmt = (f: string | null) => f ? new Date(f).toLocaleDateString("es-CO", { day: "2-digit", month: "2-digit", year: "numeric" }) : null;
              const fi = fmt(c.fecha_inicio);
              const ff = fmt(c.fecha_fin);
              return (
                <Box key={c._id} style={{ textAlign: "center", background: "rgba(124,58,237,0.08)", borderRadius: 14, padding: "12px 24px", minWidth: 180 }}>
                  <Text size="lg" fw={800} c="violet">{c.nombre}</Text>
                  {(fi || ff) && (
                    <Text size="sm" c="dimmed" mt={4}>
                      {fi ?? ""}{fi && ff ? " — " : ""}{ff ?? ""}
                    </Text>
                  )}
                </Box>
              );
            })}
          </Group>
        </Paper>
      )}

      {loading ? (
        <Center py="xl"><Loader /></Center>
      ) : proyectosVista.length === 0 ? (
        <Center py="xl">
          <Stack align="center" gap="xs">
            <ThemeIcon size={56} radius="xl" color="violet" variant="light">
              <IconTarget size={28} />
            </ThemeIcon>
            <Text fw={600}>No tienes proyectos PDI asociados</Text>
            <Text size="sm" c="dimmed">
              El administrador debe asignarte a un proyecto, acción o indicador para verlo en esta vista.
            </Text>
          </Stack>
        </Center>
      ) : (
        <>
          <Group justify="space-between" mb="sm">
            <div>
              <Text fw={700} size="xl" style={{ WebkitBackgroundClip: "text", WebkitTextFillColor: "dark", backgroundClip: "text" }}>
                {isLider && !isDirectlyResponsable
                  ? "Proyectos y acciones de tu macroproyecto"
                  : isLider
                  ? "Tus proyectos, acciones e indicadores"
                  : "Tus proyectos, acciones e indicadores"}
              </Text>
              <Text size="sm" c="dimmed">
                {isLider && isDirectlyResponsable
                  ? "Tienes un rol mixto: reportas como responsable y también puedes revisar avales como líder del macroproyecto."
                  : isLider
                  ? "Como líder puedes revisar los reportes enviados por los responsables y avalarlos."
                  : "Vista jerárquica para gestionar y reportar el avance del PDI."}
              </Text>
            </div>
            <Badge variant="outline" color="violet" radius="xl">
              {proyectosVista.length} proyecto{proyectosVista.length === 1 ? "" : "s"}
            </Badge>
          </Group>
          <Select
            placeholder="Filtrar por proyecto..."
            value={busquedaProyecto || null}
            onChange={(v) => setBusquedaProyecto(v ?? "")}
            data={proyectosVista.map((v) => ({ value: v.proyecto._id, label: `${v.proyecto.codigo} — ${v.proyecto.nombre}` }))}
            clearable
            mb="md"
            radius="xl"
            size="sm"
          />
          <Stack gap="lg">
            {proyectosVista
              .filter((vista) => {
                if (!busquedaProyecto) return true;
                return vista.proyecto._id === busquedaProyecto;
              })
              .map((vista) => {
                const esResponsableProyecto = proyectoTieneResponsable(
                  vista.proyecto,
                  requesterEmail,
                  userFullName
                );
                const esLiderProyecto = macroIdsLiderados.has(vista.proyecto.macroproyecto_id?._id);
                return (
                  <ProyectoResponsableCard
                    key={vista.proyecto._id}
                    vista={vista}
                    cortesVigentes={cortesVigentes}
                    aniosPdi={config.anios}
                    anioMeta={config.anio_fin}
                    onUpdated={handleIndicadorUpdated}
                    onSolicitarCambio={handleSolicitarCambio}
                    email={requesterEmail}
                    fullName={userFullName}
                    esLiderProyecto={canManagePdi && esLiderProyecto}
                    esResponsableProyecto={canManagePdi && esResponsableProyecto}
                    esAdmin={admin && canManagePdi}
                  />
                );
              })}
          </Stack>
        </>
      )}

      <SolicitudCambioModal
        opened={cambioModalAbierto}
        onClose={() => setCambioModalAbierto(false)}
        entity={cambioEntity}
        requesterName={requesterName}
        requesterEmail={requesterEmail}
      />
    </Container>
    </div>
    </div>
  );
}
