// src/store/canalStore.ts
/**
 * Store del CANAL GRUPAL del diagrama (CU16, v4.3).
 *
 * El canal grupal reemplaza al chat PRIVADO 1:1: los mensajes de TODOS
 * los desarrolladores del diagrama y las respuestas del Agente Dev
 * conviven en la misma conversación, y el estado vive AQUÍ (Zustand) y
 * no en el componente: así el chat NO se limpia cuando el panel se
 * desmonta por una recarga del diagrama (PageLoader), al cerrar/abrir
 * el panel IA o al cambiar de tab — solo se limpia al SALIR del editor
 * o cambiar de diagrama (lo hace DiagramEditorPage).
 *
 * Fuentes que alimentan `burbujas`:
 *   1. Historial REST (GET /ia/diagramas/{id}/mensajes) →
 *      fusionarHistorial (lo llama useAIPrompt al abrir el diagrama y
 *      cuando el WS se reconecta).
 *   2. Eventos WS `chat_message_created` (preguntas de los demás y
 *      respuestas del Agente Dev, difundidas por el backend) →
 *      agregarBurbuja (lo llama useDiagramSocket), con deduplicación
 *      por idReal / idMensaje.
 *   3. La burbuja TEMPORAL propia que crea useAIPrompt al enviar: el
 *      backend difunde el mensaje USUARIO persistido con id real y el
 *      store la REEMPLAZA por la versión definitiva (mismo contenido y
 *      mismo autor) para que nunca se vea doble.
 */

import { create } from 'zustand';

import type { AccionIAPropuesta } from '@/api/iaApi';

// ======================================================================
// Tipos
// ======================================================================
export interface BurbujaChat {
  /** id local de la burbuja: u- (temporal propia), h- (historial),
   *  c- (WS con id real), a- (respuesta REST), q-/e- (offline/error). */
  idUI: string;
  rol: 'USUARIO' | 'ASISTENTE';
  contenido: string;
  /** Nombre visible: el desarrollador que preguntó, "Agente Dev" o
   *  "Asistente Guía" (v4.3: viene del backend también en el historial). */
  autor?: string | null;
  /** Id del Usuario que escribió (para reconocer las propias). */
  idUsuario?: string | null;
  /** Id REAL del MensajeChat del backend (null en la temporal local). */
  idReal?: string | null;
  /** Id del turno ASISTENTE (RespuestaIA.id_mensaje): llave para
   *  confirmar las acciones propuestas, incluso tras recargar. */
  idMensaje?: string | null;
  acciones?: AccionIAPropuesta[];
  requiereConfirmacion?: boolean;
  /** v4.4 — el turno ASISTENTE tiene AccionIA PROPUESTA sin resolver en
   *  el backend (historial o WS sin acciones embebidas): el botón
   *  "Aplicar al diagrama" se muestra igual y al pulsarlo el cliente
   *  lista las acciones por idMensaje (GET /ia/mensajes/{id}/acciones). */
  tieneAccionesPendientes?: boolean;
  /** Resultado REAL de la confirmación (ejecutor del backend). */
  resultadoAplicacion?: 'ok' | 'parcial' | 'fallo';
  detalleAplicacion?: string;
  /** v4.3: la confirmación ya se resolvió en este cliente (oculta el
   *  botón "Aplicar al diagrama" y mantiene el "✓ Aplicado" aunque el
   *  panel se desmonte por la recarga del diagrama). */
  aplicada?: boolean;
  /** Motor que respondió (solo ASISTENTE). */
  modelo?: string | null;
  created_at?: string | null;
}

interface CanalState {
  /** Conversación completa del canal grupal (histórico + en vivo). */
  burbujas: BurbujaChat[];
  /** Id del usuario local (para reemplazar su burbuja temporal cuando
   *  el backend difunde el mensaje ya persistido). */
  miUsuarioId: string | null;
  /** Diagrama cuyo historial ya se cargó (evita re-leerlo al remontar). */
  historialDeDiagrama: string | null;
  setMiUsuarioId: (id: string | null) => void;
  agregarBurbuja: (burbuja: BurbujaChat) => void;
  actualizarBurbuja: (idUI: string, patch: Partial<BurbujaChat>) => void;
  /** Inserta los mensajes históricos (orden cronológico) sin duplicar
   *  ni reemplazar lo que ya se ve en vivo. */
  fusionarHistorial: (historicos: BurbujaChat[]) => void;
  /** Marca el diagrama cuyo historial ya se cargó. */
  marcarHistorialCargado: (diagramaId: string) => void;
  /** SOLO al salir del editor o cambiar de diagrama (DiagramEditorPage). */
  limpiarCanal: () => void;
}

// ======================================================================
// Store
// ======================================================================
export const useCanalStore = create<CanalState>((set) => ({
  burbujas: [],
  miUsuarioId: null,
  historialDeDiagrama: null,

  setMiUsuarioId: (id) => set({ miUsuarioId: id }),

  agregarBurbuja: (burbuja) =>
    set((s) => {
      // ----------------------------------------------------------------
      // v4.4 — MERGE en vez de descartar.
      // Antes: si la burbuja ya existía (por idReal o idMensaje) se
      // DEVOLVÍA el estado sin tocar. Eso perdía datos cuando la burbuja
      // del WS (sin `acciones`) llegaba ANTES que la respuesta REST (con
      // `acciones`): la deduplicación desechaba la REST y la burbuja
      // quedaba sin el botón "Aplicar al diagrama" para siempre — la
      // causa del caso "Horario" donde el agente proponía y nada se
      // podía aplicar. Ahora la versión nueva COMPLETA a la existente
      // sin pisar el estado local de confirmación ("✓ Aplicado").
      // ----------------------------------------------------------------
      const idx = s.burbujas.findIndex(
        (m) =>
          (burbuja.idReal && m.idReal === burbuja.idReal) ||
          (burbuja.idMensaje && m.idMensaje === burbuja.idMensaje)
      );
      if (idx >= 0) {
        const previa = s.burbujas[idx];
        const fusion: BurbujaChat = {
          ...previa,
          ...burbuja,
          // Identidad local de la burbuja existente (los idUI de las
          // listas de React no deben cambiar).
          idUI: previa.idUI,
          // Lo que la nueva versión no trae, se conserva de la previa:
          acciones: burbuja.acciones?.length
            ? burbuja.acciones
            : previa.acciones,
          autor: burbuja.autor ?? previa.autor,
          modelo: burbuja.modelo ?? previa.modelo,
          created_at: burbuja.created_at ?? previa.created_at,
          tieneAccionesPendientes:
            burbuja.tieneAccionesPendientes ??
            previa.tieneAccionesPendientes,
          // El estado de confirmación es LOCAL: el WS/REST nunca lo pisa
          // (si la nueva trae "aplicada por el backend", abajo se aplica).
          resultadoAplicacion: previa.resultadoAplicacion,
          detalleAplicacion: previa.detalleAplicacion,
          aplicada: previa.aplicada,
        };
        if (burbuja.aplicada) {
          fusion.aplicada = true;
          if (burbuja.resultadoAplicacion) {
            fusion.resultadoAplicacion = burbuja.resultadoAplicacion;
          }
        }
        const copia = [...s.burbujas];
        copia[idx] = fusion;
        return { burbujas: copia };
      }
      // v4.3: la difusión del mensaje USUARIO PROPIO (rol USUARIO con
      // id_usuario propio) reemplaza la burbuja temporal local por la
      // versión definitiva del backend (con id real).
      if (
        burbuja.rol === 'USUARIO' &&
        burbuja.idUsuario &&
        burbuja.idUsuario === s.miUsuarioId
      ) {
        const idxTemporal = s.burbujas.findIndex(
          (m) =>
            m.rol === 'USUARIO' &&
            m.idReal == null &&
            m.idUsuario === s.miUsuarioId &&
            m.contenido === burbuja.contenido
        );
        if (idxTemporal >= 0) {
          const copia = [...s.burbujas];
          copia[idxTemporal] = burbuja;
          return { burbujas: copia };
        }
      }
      return { burbujas: [...s.burbujas, burbuja] };
    }),

  actualizarBurbuja: (idUI, patch) =>
    set((s) => ({
      burbujas: s.burbujas.map((m) =>
        m.idUI === idUI ? { ...m, ...patch } : m
      ),
    })),

  fusionarHistorial: (historicos) =>
    set((s) => {
      const restantes = [...s.burbujas];
      const insertados: BurbujaChat[] = [];
      let cambio = false;
      const conocidos = new Set(
        restantes
          .map((m) => m.idReal)
          .filter((v): v is string => Boolean(v))
      );
      for (const h of historicos) {
        if (h.idReal && conocidos.has(h.idReal)) {
          // v4.4 — completar datos que la burbuja en vivo NO tenía (el
          // WS llega sin el flag de pendientes): no duplica, solo parcha.
          const idxVivo = restantes.findIndex(
            (m) => m.idReal === h.idReal
          );
          if (
            idxVivo >= 0 &&
            (h.tieneAccionesPendientes &&
              !restantes[idxVivo].tieneAccionesPendientes ||
              (h.autor && !restantes[idxVivo].autor))
          ) {
            restantes[idxVivo] = {
              ...restantes[idxVivo],
              tieneAccionesPendientes:
                h.tieneAccionesPendientes ||
                restantes[idxVivo].tieneAccionesPendientes,
              autor: restantes[idxVivo].autor ?? h.autor,
            };
            cambio = true;
          }
          continue;
        }
        // La pregunta propia que SOLO existía como burbuja temporal (el
        // WS estaba caído cuando se envió) se reemplaza por la real.
        if (h.rol === 'USUARIO' && h.idReal) {
          const idx = restantes.findIndex(
            (m) =>
              m.rol === 'USUARIO' &&
              m.idReal == null &&
              m.idUsuario === h.idUsuario &&
              m.contenido === h.contenido
          );
          if (idx >= 0) {
            restantes[idx] = h;
            conocidos.add(h.idReal);
            cambio = true;
            continue;
          }
        }
        conocidos.add(h.idReal ?? `ui-${h.idUI}`);
        insertados.push(h);
        cambio = true;
      }
      if (!cambio) return s;
      // Los históricos se insertan ANTES de las burbujas "en vivo" para
      // respetar el orden cronológico de la conversación.
      const idx = restantes.findIndex((m) => !m.idUI.startsWith('h-'));
      if (idx === -1) return { burbujas: [...restantes, ...insertados] };
      const copia = [...restantes];
      copia.splice(idx, 0, ...insertados);
      return { burbujas: copia };
    }),

  marcarHistorialCargado: (diagramaId) =>
    set({ historialDeDiagrama: diagramaId }),

  limpiarCanal: () => set({ burbujas: [], historialDeDiagrama: null }),
}));
