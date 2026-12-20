// src/features/diagrama-editor/hooks/useDiagramSocket.ts
/**
 * Hook que conecta el WebSocket de colaboración al `diagramaStore` y al
 * `colaboracionStore`.
 *
 * - Abre la conexión al montar (si hay usuario y diagrama).
 * - Aplica cambios remotos al store (aplicarClaseRemota, etc.).
 * - Actualiza la lista de conectados y sus cursores.
 * - Registra los EMISORES en colaboracionStore (setEmisores) para que
 *   cualquier componente del editor pueda mandar cursor / selección /
 *   eventos por el socket sin pasar por este hook.
 * - Cierra la conexión al desmontar (y limpia emisores + presencia).
 *
 * El servidor NO persiste cambios por WS: solo retransmite y registra
 * historial (collaboration_ws.py). La persistencia real la hace el
 * cliente con las llamadas REST habituales del diagramaStore; el WS
 * notifica a los demás colaboradores.
 */

import { useCallback, useEffect, useRef } from 'react';

import { useAuthStore, useCanalStore, useColaboracionStore, useDiagramaStore } from '@/store';
import type {
  AtributoUML,
  ClaseUML,
  Id,
  InterfazUML,
  OperacionUML,
  RelacionUML,
} from '@/types';
import {
  createSocketClient,
  type SocketClient,
  type WSMessage,
} from '@/websocket';

// ======================================================================
// Tipos
// ======================================================================
interface UseDiagramSocketOptions {
  /** ObjectId hex del diagrama (string en el Ciclo 2). */
  diagramaId: Id | null;
  /** Si es false, el hook no abre la conexión (ej. modo solo lectura). */
  enabled?: boolean;
}

interface UseDiagramSocketReturn {
  /** Emitir al servidor que el cursor cambió. Llamar con throttle. */
  emitCursor: (x: number, y: number) => void;
  /** Emitir la selección actual. */
  emitSelection: (tipo: string, id: Id) => void;
  /** Emitir un cambio del diagrama (creación, modificación, borrado). */
  emitDiagramEvent: (type: string, payload: Record<string, unknown>) => void;
}

/** Intervalo mínimo entre emisiones de cursor (50 ms = máx 20/s). */
const CURSOR_THROTTLE_MS = 50;

// ======================================================================
// Hook
// ======================================================================
export function useDiagramSocket({
  diagramaId,
  enabled = true,
}: UseDiagramSocketOptions): UseDiagramSocketReturn {
  const clientRef = useRef<SocketClient | null>(null);

  // --- Stores (acciones estables: zustand no las cambia de identidad) ---
  const usuario = useAuthStore((s) => s.usuario);

  const setConnected = useColaboracionStore((s) => s.setConnected);
  const setConectados = useColaboracionStore((s) => s.setConectados);
  const agregarColaborador = useColaboracionStore((s) => s.agregarColaborador);
  const quitarColaborador = useColaboracionStore((s) => s.quitarColaborador);
  const actualizarCursorRemoto = useColaboracionStore((s) => s.actualizarCursor);
  const actualizarSeleccionRemota = useColaboracionStore(
    (s) => s.actualizarSeleccion
  );
  const limpiarColaboracion = useColaboracionStore((s) => s.limpiar);
  const setMiUsuarioId = useColaboracionStore((s) => s.setMiUsuarioId);
  const setEmisores = useColaboracionStore((s) => s.setEmisores);

  // Canal grupal (CU16, v2): mensajes en vivo del diagrama
  const agregarMensajeCanal = useCanalStore((s) => s.agregarMensaje);

  // Acciones del diagramaStore para aplicar cambios remotos
  const aplicarClaseRemota = useDiagramaStore((s) => s.aplicarClaseRemota);
  const aplicarClaseEliminada = useDiagramaStore((s) => s.aplicarClaseEliminada);
  const aplicarRelacionRemota = useDiagramaStore((s) => s.aplicarRelacionRemota);
  const aplicarRelacionEliminada = useDiagramaStore(
    (s) => s.aplicarRelacionEliminada
  );
  const aplicarAtributoRemota = useDiagramaStore(
    (s) => s.aplicarAtributoRemota
  );
  const aplicarAtributoEliminada = useDiagramaStore(
    (s) => s.aplicarAtributoEliminada
  );
  const aplicarOperacionRemota = useDiagramaStore(
    (s) => s.aplicarOperacionRemota
  );
  const aplicarOperacionEliminada = useDiagramaStore(
    (s) => s.aplicarOperacionEliminada
  );
  const aplicarInterfazRemota = useDiagramaStore(
    (s) => s.aplicarInterfazRemota
  );
  const aplicarInterfazEliminada = useDiagramaStore(
    (s) => s.aplicarInterfazEliminada
  );

  // ------------------------------------------------------------------
  // Manejo de mensajes entrantes
  // ------------------------------------------------------------------
  const handleMessage = useCallback(
    (message: WSMessage) => {
      const payload = (message.payload ?? {}) as Record<string, unknown>;
      const sender = message.sender;

      // Ignorar mensajes propios (el backend ya excluye al emisor en el
      // broadcast; esto cubre sync_snapshot y casos futuros).
      if (sender && usuario && sender.id === usuario.id) return;

      switch (message.type) {
        // ---------- Presencia ----------
        case 'join': {
          const id = sender?.id ?? (payload.id_usuario as Id | undefined);
          const nombre =
            sender?.nombre ?? (payload.nombre as string | undefined);
          if (id && nombre) {
            agregarColaborador({ id, nombre });
          }
          break;
        }

        case 'leave': {
          const id = sender?.id ?? (payload.id_usuario as Id | undefined);
          if (id) quitarColaborador(id);
          break;
        }

        case 'cursor_moved':
          if (
            sender &&
            typeof payload.x === 'number' &&
            typeof payload.y === 'number'
          ) {
            actualizarCursorRemoto(sender.id, {
              x: payload.x,
              y: payload.y,
            });
          }
          break;

        case 'selection_changed':
          if (
            sender &&
            typeof payload.tipo === 'string' &&
            typeof payload.id === 'string'
          ) {
            actualizarSeleccionRemota(sender.id, {
              tipo: payload.tipo,
              id: payload.id,
            });
          }
          break;

        case 'sync_snapshot':
          if (Array.isArray(payload.conectados)) {
            setConectados(
              payload.conectados as Array<{ id: Id; nombre: string }>
            );
          }
          break;

        // ---------- Cambios en clases ----------
        case 'class_created':
        case 'class_updated':
          if (typeof payload.id === 'string') {
            aplicarClaseRemota(payload as unknown as ClaseUML);
          }
          break;

        case 'class_deleted': {
          const claseId = (payload.id ?? payload.id_clase) as Id | undefined;
          if (typeof claseId === 'string') aplicarClaseEliminada(claseId);
          break;
        }

        // ---------- Cambios en relaciones ----------
        case 'relation_created':
        case 'relation_updated':
          if (typeof payload.id === 'string') {
            aplicarRelacionRemota(payload as unknown as RelacionUML);
          }
          break;

        case 'relation_deleted': {
          const relId = (payload.id ?? payload.id_relacion) as Id | undefined;
          if (typeof relId === 'string') aplicarRelacionEliminada(relId);
          break;
        }

        // ---------- Cambios en atributos (v1: incremental) ----------
        // Payload emitido por diagramaStore: { id_clase, atributo }.
        // Se acepta también el atributo a nivel superior por robustez.
        case 'attribute_created':
        case 'attribute_updated': {
          const bruto = (payload.atributo ?? payload) as Partial<AtributoUML> &
            Pick<AtributoUML, 'id' | 'nombre' | 'tipo_dato'>;
          if (typeof bruto?.id === 'string' && typeof bruto.nombre === 'string') {
            aplicarAtributoRemota(
              (payload.id_clase as Id | undefined) ?? null,
              bruto
            );
          }
          break;
        }

        case 'attribute_deleted': {
          const atributoId = (payload.id_atributo ??
            payload.id) as Id | undefined;
          if (typeof atributoId === 'string')
            aplicarAtributoEliminada(atributoId);
          break;
        }

        // ---------- Cambios en operaciones (v1: incremental) ----------
        case 'operation_created':
        case 'operation_updated': {
          const bruto = (payload.operacion ?? payload) as Partial<OperacionUML> &
            Pick<OperacionUML, 'id' | 'nombre'>;
          if (typeof bruto?.id === 'string' && typeof bruto.nombre === 'string') {
            aplicarOperacionRemota(
              (payload.id_clase as Id | undefined) ?? null,
              bruto
            );
          }
          break;
        }

        case 'operation_deleted': {
          const operacionId = (payload.id_operacion ??
            payload.id) as Id | undefined;
          if (typeof operacionId === 'string')
            aplicarOperacionEliminada(operacionId);
          break;
        }

        // ---------- Cambios en interfaces (v1 UML 2.5.1) ----------
        case 'interface_created':
        case 'interface_updated':
          if (
            typeof payload.id === 'string' &&
            typeof payload.nombre === 'string'
          ) {
            aplicarInterfazRemota(payload as unknown as InterfazUML);
          }
          break;

        case 'interface_deleted': {
          const ifaceId = (payload.id_interfaz ??
            payload.id) as Id | undefined;
          if (typeof ifaceId === 'string') aplicarInterfazEliminada(ifaceId);
          break;
        }

        // ---------- Canal grupal (CU16, v2) ----------
        // Payload del backend:
        //  - Pregunta de otro desarrollador (retransmitida con sender):
        //    { rol: 'USUARIO', contenido, origen } + sender{id,nombre}
        //  - Respuesta del Agente Dev (difundida SIN sender):
        //    { id, rol: 'ASISTENTE', contenido, modelo, autor, ... }
        // El mensaje del PROPIO autor no llega por acá (el backend lo
        // excluye / el gate de arriba lo filtra): su burbuja es local.
        case 'chat_message_created': {
          const contenido = String(payload.contenido ?? '').trim();
          if (!contenido) break;
          const rol = payload.rol === 'ASISTENTE' ? 'ASISTENTE' : 'USUARIO';
          agregarMensajeCanal({
            id:
              typeof payload.id === 'string' && payload.id
                ? payload.id
                : `ws-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            rol,
            contenido,
            autor:
              rol === 'ASISTENTE'
                ? (String(payload.autor ?? 'Agente Dev'))
                : (sender?.nombre ?? 'Desarrollador'),
            modelo:
              typeof payload.modelo === 'string' ? payload.modelo : null,
            created_at:
              typeof payload.created_at === 'string'
                ? payload.created_at
                : null,
            idMensaje:
              rol === 'ASISTENTE' && typeof payload.id === 'string'
                ? payload.id
                : null,
          });
          break;
        }

        // ---------- Notificaciones del Agente Dev ----------
        case 'ai_action_applied': {
          // El Agente Dev aplicó acciones sobre el diagrama (backend
          // ejecutor). El estado del lienzo cambia en el servidor, así
          // que la única sincronización segura es recargar el diagrama
          // completo. El propio ejecutor del turno ya la hizo: los demás
          // participantes llegan acá. Se ignora si no hay diagrama
          // cargado o si la recarga previa sigue en vuelo.
          if (!diagramaId) break;
          const store = useDiagramaStore.getState();
          if (store.isLoading) break;
          void store.cargarDiagrama(diagramaId);
          break;
        }

        // ---------- Eventos no manejados ----------
        default:
          // sync/ping/pong/error se manejan en el client y en presencia.
          break;
      }
    },
    [
      usuario,
      diagramaId,
      agregarColaborador,
      quitarColaborador,
      actualizarCursorRemoto,
      actualizarSeleccionRemota,
      setConectados,
      aplicarClaseRemota,
      aplicarClaseEliminada,
      aplicarRelacionRemota,
      aplicarRelacionEliminada,
      aplicarAtributoRemota,
      aplicarAtributoEliminada,
      aplicarOperacionRemota,
      aplicarOperacionEliminada,
      aplicarInterfazRemota,
      aplicarInterfazEliminada,
      agregarMensajeCanal,
    ]
  );

  // ------------------------------------------------------------------
  // Conexión al montar / cierre al desmontar
  // ------------------------------------------------------------------
  useEffect(() => {
    if (!diagramaId || !enabled || !usuario) return;

    setMiUsuarioId(usuario.id);

    const client = createSocketClient(diagramaId, {
      onOpen: () => {
        setConnected(true);
      },
      onClose: () => {
        setConnected(false);
      },
      onMessage: handleMessage,
      onStatusChange: (status) => {
        setConnected(status === 'connected');
      },
    });

    // Emisores disponibles para TODO el editor vía colaboracionStore
    // (el lienzo llama setEmisores una vez y emite desde cualquier lado).
    setEmisores({
      cursor: (x: number, y: number) => client.sendCursor(x, y),
      seleccion: (tipo: string, id: Id) => client.sendSelection(tipo, id),
      evento: (tipo: string, payload: Record<string, unknown>) =>
        client.sendDiagramEvent(tipo, payload),
    });

    client.connect();
    clientRef.current = client;

    return () => {
      client.close();
      clientRef.current = null;
      // Emisores fuera antes que la presencia (nadie debe emitir con el
      // socket ya cerrado).
      setEmisores({ cursor: null, seleccion: null, evento: null });
      limpiarColaboracion();
      setMiUsuarioId(null);
    };
    // handleMessage cambia con la identidad del usuario; el efecto
    // depende de usuario?.id. El client no debe recrearse por cada
    // render de handleMessage: el handler queda capturado al conectar.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [diagramaId, enabled, usuario?.id]);

  // ------------------------------------------------------------------
  // Emisores directos (con throttle para el cursor)
  // ------------------------------------------------------------------
  const lastCursorSent = useRef(0);

  const emitCursor = useCallback((x: number, y: number) => {
    const now = Date.now();
    // Throttle: máx 20 emisiones por segundo (50 ms).
    if (now - lastCursorSent.current < CURSOR_THROTTLE_MS) return;
    lastCursorSent.current = now;
    clientRef.current?.sendCursor(x, y);
  }, []);

  const emitSelection = useCallback((tipo: string, id: Id) => {
    clientRef.current?.sendSelection(tipo, id);
  }, []);

  const emitDiagramEvent = useCallback(
    (type: string, payload: Record<string, unknown>) => {
      clientRef.current?.sendDiagramEvent(type, payload);
    },
    []
  );

  return {
    emitCursor,
    emitSelection,
    emitDiagramEvent,
  };
}

export default useDiagramSocket;