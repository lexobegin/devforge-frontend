// src/features/diagrama-editor/ai-assistant/useAIPrompt.ts
/**
 * Hook del chat con la IA Agente Dev (prompts de voz/texto) — Ciclo 2.
 *
 * Flujo REAL del backend (ia_router.py — NADA se aplica solo):
 * 1. `iaApi.enviarPrompt` → POST /ia/proyectos/{proyecto_id}/prompt:
 *    persiste el MensajeChat del usuario, consulta al agente (o al chat
 *    general si no trae id_diagrama) y devuelve la RespuestaIA con las
 *    acciones PROPUESTAS, sin tocar el lienzo.
 * 2. El usuario confirma → `aplicarAcciones`:
 *    a. ids de las AccionIA: primero los que trae la respuesta del turno
 *       (RespuestaIA.acciones_propuestas[].id); si no vienen (turnos
 *       viejos del historial), GET /ia/mensajes/{id}/acciones.
 *    b. POST /ia/acciones/confirmar {id_mensaje, acciones_a_aplicar} →
 *       el EJECUTOR del backend (EjecutorAccionesService) valida cada
 *       payload y muta los embebidos del Diagrama: es la ÚNICA puerta por
 *       la que una acción de la IA llega al lienzo. Devuelve cada acción
 *       con su estado final APLICADA/FALLIDA.
 *    c. El diagrama cambió EN EL SERVIDOR → se recarga con
 *       cargarDiagrama para reflejar la verdad del backend.
 *
 * ⚠️ v4.3 — CHAT GRUPAL COMO HISTÓRICO (CU16):
 * - La conversación ya NO vive en el useState de este hook: vive en el
 *   canalStore (`burbujas`). Por eso el chat NO SE LIMPIA cuando pulsar
 *   "Aplicar" recarga el diagrama (PageLoader desmonta el panel), ni al
 *   cerrar/abrir el panel IA, ni al cambiar de tab — solo se limpia al
 *   CAMBIAR de diagrama (lo hace este hook al detectar otro id).
 * - La difusión la hace el BACKEND: canal_service persiste la pregunta y
 *   la respuesta y difunde ambas por WS (chat_message_created) a TODOS
 *   los conectados del diagrama, incluido el autor (que reemplaza su
 *   burbuja temporal por la versión definitiva con id real). El cliente
 *   NO emite nada por el socket: el backend es la única fuente del canal
 *   (así la pregunta y la respuesta quedan en mensajes_chat como
 *   histórico para los miembros que entren después).
 * - Al reconectar el WS se re-sincroniza el historial (fusionarHistorial
 *   deduplica por id real) para no perder lo difundido mientras el
 *   socket estuvo caído.
 *
 * OFFLINE (objetivo 2 del ajuste, plan F50 ← F23-F26): el envío pasa por
 * `useAIOffline().enviarPrompt` — con conexión hace el POST normal; sin
 * conexión (o con error de red) ENCOLA el prompt en IndexedDB y devuelve
 * null (la burbuja avisa "encolado"). Cuando la cola lo reenvía al
 * reconectar, la respuesta llega por el evento
 * `devforge:ia-respuesta-reenviada` y se agrega al chat como mensaje del
 * asistente, con sus acciones confirmables (mismo flujo).
 */

import { useCallback, useEffect, useState } from 'react';

import { iaApi } from '@/api';
import { useAIOffline } from '@/hooks/useAIOffline';
import { EVENTO_IA_REENVIADA } from '@/offline/iaOfflineQueue';
import { EVENTO_WS_RECONECTADO } from '@/features/diagrama-editor/hooks/useDiagramSocket';
import {
  useCanalStore,
  useDiagramaStore,
  toast,
} from '@/store';
import type { Id } from '@/types';
import type {
  OrigenMensaje,
  RespuestaIA,
} from '@/api/iaApi';
import type { BurbujaChat } from '@/store/canalStore';

// ======================================================================
// Contrato público del hook
// ======================================================================
interface UseAIPromptReturn {
  /** Conversación COMPLETA del canal grupal (histórico + en vivo). */
  mensajes: BurbujaChat[];
  enviando: boolean;
  /** Prompts encolados en IndexedDB sin conexión (badge del chat). */
  pendientes: number;
  /** ¿Hay un reenvío de la cola en curso? */
  procesando: boolean;
  enviarPrompt: (texto: string, origen?: OrigenMensaje) => Promise<void>;
  aplicarAcciones: (idBurbuja: string) => Promise<void>;
  /** Fuerza el reenvío de los prompts encolados ("Enviar pendientes"). */
  procesarPendientes: () => Promise<void>;
}

// ======================================================================
// Mapeo MensajeChatCanal (REST) → BurbujaChat del canalStore
// ======================================================================
function aBurbujaHistorica(m: {
  id: Id;
  id_usuario: Id;
  rol: string;
  contenido: string;
  modelo: string | null;
  created_at: string;
  autor?: string | null;
  tiene_acciones_pendientes?: boolean;
}): BurbujaChat {
  const esAsistente = m.rol === 'ASISTENTE';
  return {
    idUI: `h-${m.id}`,
    rol: esAsistente ? 'ASISTENTE' : 'USUARIO',
    contenido: m.contenido,
    autor: m.autor || (esAsistente ? 'Agente Dev' : null),
    idUsuario: m.id_usuario,
    idReal: m.id,
    // El turno ASISTENTE del historial trae su idMensaje: es la llave
    // para listar y confirmar sus acciones (vienen sin ids embebidos).
    idMensaje: esAsistente ? m.id : null,
    requiereConfirmacion: esAsistente,
    // v4.4: el historial marca los turnos con AccionIA PROPUESTA sin
    // resolver — la burbuja muestra el botón "Aplicar al diagrama" aunque
    // las acciones no viajen embebidas (se listan por idMensaje al pulsar).
    tieneAccionesPendientes: esAsistente
      ? m.tiene_acciones_pendientes === true
      : undefined,
    modelo: m.modelo,
    created_at: m.created_at,
  };
}

export function useAIPrompt(
  proyectoId: Id | null,
  diagramaId: Id | null
): UseAIPromptReturn {
  // El estado de la conversación vive en el canalStore (v4.3): el chat
  // sobrevive a recargas del diagrama y desmontajes del panel.
  const mensajes = useCanalStore((s) => s.burbujas);
  const [enviando, setEnviando] = useState(false);

  // ------------------------------------------------------------------
  // (1) Historial del canal grupal (CU16, v4.3): se carga UNA VEZ por
  //     diagrama. Al cambiar de diagrama se limpia y se recarga — ahí y
  //     solo ahí se pierde de vista la conversación anterior.
  // ------------------------------------------------------------------
  useEffect(() => {
    if (!diagramaId) return;
    const store = useCanalStore.getState();
    if (store.historialDeDiagrama === String(diagramaId)) return;

    // Cambio de diagrama (o primera carga): la conversación anterior se
    // sale de vista y entra la de este diagrama (histórico del backend).
    store.limpiarCanal();
    // Se marca ANTES del fetch: evita dobles cargas (React StrictMode
    // monta/desmonta/remonta el efecto dos veces).
    useCanalStore.getState().marcarHistorialCargado(String(diagramaId));

    let cancelado = false;
    void (async () => {
      try {
        // El backend devuelve el más nuevo primero: se reordena.
        const filas = await iaApi.listarMensajesDiagrama(diagramaId, {
          limit: 100,
        });
        if (cancelado) return;
        const historicos = [...filas]
          .reverse()
          .map(aBurbujaHistorica);
        useCanalStore.getState().fusionarHistorial(historicos);
      } catch {
        // Sin historial disponible (404/red): el chat sigue usable y los
        // mensajes en vivo (WS) llegan igual.
      }
    })();
    return () => {
      cancelado = true;
    };
  }, [diagramaId]);

  // Cola offline del Agente Dev (F26): online → POST normal; offline →
  // encola en IndexedDB y devuelve null (los toasts los pone el hook).
  const {
    pendientes,
    procesando,
    enviarPrompt: enviarPromptCola,
    procesarAhora,
  } = useAIOffline();

  // ------------------------------------------------------------------
  // (2) Respuestas de prompts reenviados por la cola (al reconectar)
  // ------------------------------------------------------------------
  useEffect(() => {
    const handler = (e: Event) => {
      const { respuesta } = (e as CustomEvent).detail as {
        respuesta?: RespuestaIA;
      };
      if (!respuesta) return;
      const aplicadasAuto = respuesta.acciones_aplicadas === true;
      useCanalStore.getState().agregarBurbuja({
        idUI: `a-${Date.now()}`,
        rol: 'ASISTENTE',
        contenido: respuesta.texto_respuesta,
        autor: 'Agente Dev',
        idMensaje: respuesta.id_mensaje ?? null,
        acciones: respuesta.acciones_propuestas,
        requiereConfirmacion: respuesta.requiere_confirmacion,
        ...(aplicadasAuto
          ? { aplicada: true, resultadoAplicacion: 'ok' as const }
          : {}),
      });
    };
    window.addEventListener(EVENTO_IA_REENVIADA, handler);
    return () => window.removeEventListener(EVENTO_IA_REENVIADA, handler);
  }, []);

  // ------------------------------------------------------------------
  // (3) v4.3: re-sincronizar el historial cuando el WS RECONECTA.
  // ------------------------------------------------------------------
  // Si el socket del canal estaba caído cuando el Agente respondió (o
  // cuando otro desarrollador preguntó), esas burbujas nunca llegaron por
  // WS. Al reconectar se vuelve a leer el historial del backend y
  // fusionarHistorial agrega SOLO los mensajes que faltan (deduplica por
  // id real y reemplaza la burbuja temporal propia si corresponde). Esto
  // garantiza que TODOS los miembros vean la conversación completa aunque
  // el WS les haya fallado un rato.
  useEffect(() => {
    const handler = () => {
      if (!diagramaId) return;
      void (async () => {
        try {
          const filas = await iaApi.listarMensajesDiagrama(diagramaId, {
            limit: 100,
          });
          const historicos = [...filas]
            .reverse()
            .map(aBurbujaHistorica);
          useCanalStore.getState().fusionarHistorial(historicos);
        } catch {
          // Sin historial disponible: el chat sigue usable.
        }
      })();
    };
    window.addEventListener(EVENTO_WS_RECONECTADO, handler);
    return () => window.removeEventListener(EVENTO_WS_RECONECTADO, handler);
  }, [diagramaId]);

  // ------------------------------------------------------------------
  // Enviar prompt (TEXTO tipeado o VOZ ya transcrita)
  // ------------------------------------------------------------------
  const enviarPrompt = useCallback(
    async (texto: string, origen: OrigenMensaje = 'TEXTO') => {
      const t = texto.trim();
      if (!proyectoId || !t) return;

      // Burbuja TEMPORAL propia (sin id real): cuando el backend difunda
      // el mensaje USUARIO ya persistido, agregarBurbuja la reemplaza por
      // la versión definitiva (mismo contenido y autor) — nunca se ve
      // doble y el chat queda con el histórico real.
      const idTemporal = `u-${Date.now()}`;
      useCanalStore.getState().agregarBurbuja({
        idUI: idTemporal,
        rol: 'USUARIO',
        contenido: t,
        autor: null,
        idUsuario: useCanalStore.getState().miUsuarioId,
        idReal: null,
        idMensaje: null,
      });

      setEnviando(true);

      try {
        // Con conexión → POST normal; sin conexión (o error de red) →
        // la cola encola el prompt y devuelve null.
        const respuesta = await enviarPromptCola(proyectoId, {
          texto_prompt: t,
          origen,
          id_diagrama: diagramaId ?? null,
        });

        if (!respuesta) {
          // Encolado offline: el asistente contestará al reconectar
          // (la respuesta llega por el evento EVENTO_IA_REENVIADA).
          useCanalStore.getState().agregarBurbuja({
            idUI: `q-${Date.now()}`,
            rol: 'ASISTENTE',
            contenido:
              'Sin conexión: tu prompt quedó encolado y se enviará solo al reconectar.',
          });
          return;
        }

        // La respuesta llega TAMBIÉN por el WS del canal grupal
        // (chat_message_created): agregarBurbuja DEDUPLICA Y FUSIONA por
        // idMensaje (v4.4), así que da igual qué vía llegue primero: el
        // WS trae las acciones en el payload y la REST las completa.
        // v4.4 — `acciones_aplicadas`: el CANAL ya aplicó las acciones
        // pendientes (confirmación por texto "confirmado"/"ok crealo"):
        // la burbuja nace resuelta (sin botón) y el lienzo se recarga.
        const aplicadasAuto = respuesta.acciones_aplicadas === true;
        useCanalStore.getState().agregarBurbuja({
          idUI: `a-${Date.now()}`,
          rol: 'ASISTENTE',
          contenido: respuesta.texto_respuesta,
          autor: 'Agente Dev',
          idMensaje: respuesta.id_mensaje ?? null,
          acciones: respuesta.acciones_propuestas,
          requiereConfirmacion: respuesta.requiere_confirmacion,
          ...(aplicadasAuto
            ? { aplicada: true, resultadoAplicacion: 'ok' as const }
            : {}),
        });

        // Si la respuesta no propone acciones (y no las aplicó), no hay
        // nada que confirmar.
        if (
          respuesta.acciones_propuestas.length === 0 &&
          !aplicadasAuto
        ) {
          toast.info('La IA no propuso acciones concretas');
        }

        // v4.4 — el lienzo cambió EN EL SERVIDOR (aplicación por texto):
        // recargar la verdad del backend para ver la clase/relación nueva.
        if (aplicadasAuto && diagramaId) {
          await useDiagramaStore.getState().cargarDiagrama(diagramaId);
        }
      } catch (err) {
        // Los errores de negocio/validación SÍ propagan desde la cola.
        toast.error(
          err instanceof Error ? err.message : 'Error al contactar la IA'
        );
        useCanalStore.getState().agregarBurbuja({
          idUI: `e-${Date.now()}`,
          rol: 'ASISTENTE',
          contenido: 'No pude procesar tu solicitud. Intentá de nuevo.',
        });
      } finally {
        setEnviando(false);
      }
    },
    [proyectoId, diagramaId, enviarPromptCola]
  );

  // ------------------------------------------------------------------
  // Confirmar las acciones del turno (el ejecutor del backend aplica)
  // ------------------------------------------------------------------
  // v4 FIX del "✓ Aplicado" sin efecto + v4.3 sobre el canalStore:
  // 1) Los ids de las AccionIA viajan en la respuesta del turno
  //    (RespuestaIA.acciones_propuestas[].id): se confirman DIRECTAMENTE
  //    por id, sin pasar por el listado por mensaje (que antes volvía
  //    vacío y el hook marcaba el turno como aplicado sin aplicar nada).
  // 2) El estado de la burbuja refleja el resultado REAL (ok / parcial /
  //    fallo con el detalle_resultado del ejecutor) y PERSISTE en el
  //    canalStore: aunque pulsar "Aplicar" recargue el diagrama y el
  //    panel se desmonte, el chat NO se limpia y el "✓ Aplicado" queda.
  const aplicarAcciones = useCallback(
    async (idBurbuja: string) => {
      const canal = useCanalStore.getState();
      const mensaje = canal.burbujas.find((m) => m.idUI === idBurbuja);
      if (!mensaje || mensaje.aplicada) return;

      if (!diagramaId) {
        toast.error('Las acciones del agente requieren un diagrama abierto');
        return;
      }
      if (!mensaje.idMensaje) {
        toast.error(
          'Ese turno no tiene acciones confirmables en el backend'
        );
        return;
      }

      try {
        // (a) Ids a confirmar: primero los que trae la respuesta del
        //     turno (v4); si no vienen (turnos viejos del historial), se
        //     listan del backend (que resuelve el turno en ambas formas).
        let ids = (mensaje.acciones ?? [])
          .map((a) => a.id)
          .filter((v): v is string => Boolean(v));

        if (ids.length === 0) {
          const acciones = await iaApi.listarAccionesDeMensaje(
            mensaje.idMensaje
          );
          ids = acciones
            .filter((a) => a.estado === 'PROPUESTA')
            .map((a) => a.id);
        }

        if (ids.length === 0) {
          useCanalStore.getState().actualizarBurbuja(idBurbuja, {
            resultadoAplicacion: 'fallo',
            detalleAplicacion: 'No quedan acciones pendientes por confirmar',
          });
          toast.info('Ese turno ya no tiene acciones pendientes');
          return;
        }

        // (b) Confirmar por ids → el ejecutor valida y muta el Diagrama.
        const resultados = await iaApi.confirmarAcciones(
          mensaje.idMensaje,
          ids
        );
        const aplicadas = resultados.filter(
          (r) => r.estado === 'APLICADA'
        ).length;
        const fallidas = resultados.filter(
          (r) => r.estado === 'FALLIDA'
        ).length;
        const detalles = resultados
          .filter((r) => r.estado === 'FALLIDA' && r.detalle_resultado)
          .map((r) => r.detalle_resultado as string);
        for (const d of detalles) {
          console.warn(`[IA] Acción fallida: ${d}`);
        }

        const estado: 'ok' | 'parcial' | 'fallo' =
          fallidas === 0 && aplicadas > 0
            ? 'ok'
            : aplicadas > 0
              ? 'parcial'
              : 'fallo';

        useCanalStore.getState().actualizarBurbuja(idBurbuja, {
          aplicada: estado === 'ok',
          resultadoAplicacion: estado,
          detalleAplicacion: detalles.join('\n') || undefined,
        });

        if (estado === 'ok') {
          toast.success(
            `${aplicadas} acción${aplicadas !== 1 ? 'es' : ''} aplicada${
              aplicadas !== 1 ? 's' : ''
            } al diagrama`
          );
        } else if (estado === 'parcial') {
          toast.warning(
            `${aplicadas} aplicada(s), ${fallidas} fallida(s) — revisá el detalle en el chat`
          );
        } else {
          toast.error('Ninguna acción pudo aplicarse');
        }

        // (c) El lienzo cambió en el SERVIDOR: recargar la verdad (solo
        //     si algo se aplicó; con todo fallido no hay nada nuevo).
        //     v4.3: esta recarga ya NO borra el chat — las burbujas viven
        //     en el canalStore, no en el componente.
        if (aplicadas > 0) {
          await useDiagramaStore.getState().cargarDiagrama(diagramaId);
        }
      } catch (err) {
        toast.error(
          err instanceof Error
            ? err.message
            : 'No se pudieron aplicar las acciones'
        );
      }
    },
    [diagramaId]
  );

  // Reenvío manual de la cola (los toasts de resumen los pone el hook;
  // las respuestas entran al chat por el evento de reenvío).
  const procesarPendientes = useCallback(async () => {
    await procesarAhora();
  }, [procesarAhora]);

  return {
    mensajes,
    enviando,
    pendientes,
    procesando,
    enviarPrompt,
    aplicarAcciones,
    procesarPendientes,
  };
}

export default useAIPrompt;
