// src/store/canalStore.ts
/**
 * Store del CANAL GRUPAL del diagrama (CU16, v2 Ciclo 2).
 *
 * El canal grupal reemplaza al chat PRIVADO 1:1: los mensajes de TODOS
 * los desarrolladores del diagrama y las respuestas del Agente Dev
 * conviven en la misma conversación.
 *
 * - La lista la ALIMENTAN dos fuentes:
 *   1. El historial REST (GET /ia/diagramas/{id}/mensajes) que carga
 *      useAIPrompt al abrir el diagrama (setMensajes).
 *   2. Los eventos WS `chat_message_created` que aplican
 *      useDiagramSocket (agregarMensaje — con deduplicación por id).
 * - `limpiar` se llama al desmontar el editor para no arrastrar la
 *   conversación de un diagrama a otro.
 * - Los mensajes del AUTOR no pasan por acá: su burbuja la crea
 *   useAIPrompt en local (y la deduplica el id del backend cuando
 *   llega la respuesta).
 */

import { create } from 'zustand';

// ======================================================================
// Tipos
// ======================================================================
export interface MensajeCanal {
  /** id del MensajeChat del backend (hex) o id local (u-/a-<ts>). */
  id: string;
  rol: 'USUARIO' | 'ASISTENTE';
  contenido: string;
  /** Nombre visible: el desarrollador que preguntó, "Agente Dev" o
   *  "Asistente Guía". */
  autor: string;
  /** Motor que respondió (solo ASISTENTE). */
  modelo?: string | null;
  created_at?: string | null;
  /** Id del turno en el backend (RespuestaIA.id_mensaje): llave para
   *  confirmar las acciones propuestas, incluso tras recargar. */
  idMensaje?: string | null;
}

interface CanalState {
  mensajes: MensajeCanal[];
  setMensajes: (mensajes: MensajeCanal[]) => void;
  agregarMensaje: (mensaje: MensajeCanal) => void;
  limpiar: () => void;
}

// ======================================================================
// Store
// ======================================================================
export const useCanalStore = create<CanalState>((set) => ({
  mensajes: [],

  setMensajes: (mensajes) => set({ mensajes }),

  agregarMensaje: (mensaje) =>
    set((s) => {
      // Deduplicación: el backend difunde la respuesta del Agente a
      // TODOS (incluido el autor del turno, que ya la tiene por REST)
      // y el mensaje idéntico podría llegar dos veces.
      if (s.mensajes.some((m) => m.id === mensaje.id)) return s;
      if (
        mensaje.idMensaje &&
        s.mensajes.some((m) => m.idMensaje === mensaje.idMensaje)
      ) {
        return s;
      }
      return { mensajes: [...s.mensajes, mensaje] };
    }),

  limpiar: () => set({ mensajes: [] }),
}));
