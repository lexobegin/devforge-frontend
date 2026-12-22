// src/features/diagrama-editor/ai-assistant/AIChatPanel.tsx
/**
 * Panel de chat del CANAL GRUPAL del diagrama (CU16, v4.3).
 *
 * - Lista de burbujas: preguntas de TODOS los desarrolladores + respuestas
 *   del Agente Dev (histórico del backend + en vivo por WS).
 * - Input de texto al pie (Enter envía, Shift+Enter salto de línea).
 * - Si el Agente propone acciones, botón "Aplicar al diagrama" (la
 *   confirmación por ids la resuelve useAIPrompt → POST
 *   /ia/acciones/confirmar; NADA se aplica sin confirmación explícita).
 *
 * v4.3: SIN botón "Limpiar chat" — el canal es GRUPAL e HISTÓRICO: la
 * conversación queda para los miembros (se limpia solo al cambiar de
 * diagrama, decisión de useAIPrompt). El estado vive en el canalStore,
 * así que recargar el diagrama tras "Aplicar" ya no borra el chat ni el
 * "✓ Aplicado".
 *
 * El tipo BurbujaChat vive en store/canalStore (única fuente de verdad):
 * el paste duplicaba la interfaz acá y podía desincronizarse.
 */

import { FormEvent, useEffect, useRef, useState } from 'react';

import Button from '@/components/Button';
import type { BurbujaChat } from '@/store/canalStore';

interface AIChatPanelProps {
  mensajes: BurbujaChat[];
  enviando: boolean;
  onEnviar: (texto: string) => Promise<void>;
  /** idUI de la burbuja ASISTENTE cuyas acciones se confirman. */
  onAplicar: (idBurbuja: string) => Promise<void>;
  disabled?: boolean;
  /** Prompts encolados sin conexión (cola IA del F26). */
  pendientes?: number;
  /** ¿Reenvío de la cola en curso? */
  procesandoPendientes?: boolean;
  /** Reenvía manualmente los prompts encolados. */
  onProcesarPendientes?: () => void;
}

export function AIChatPanel({
  mensajes,
  enviando,
  onEnviar,
  onAplicar,
  disabled = false,
  pendientes = 0,
  procesandoPendientes = false,
  onProcesarPendientes,
}: AIChatPanelProps) {
  const [texto, setTexto] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);

  // Auto-scroll al final cuando llegan mensajes
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [mensajes.length, enviando]);

  // Envío común del form y del atajo Enter (sin casts de eventos).
  async function enviar() {
    const t = texto.trim();
    if (!t || enviando || disabled) return;
    setTexto('');
    await onEnviar(t);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    await enviar();
  }

  return (
    <div className="flex h-full flex-col">
      {/* Aviso de cola offline (F26): prompts que esperan reconexión */}
      {pendientes > 0 && (
        <div className="flex items-center justify-between gap-2 border-b border-surface-800 bg-surface-900/60 px-3 py-1.5">
          <span className="text-[11px] text-surface-400">
            {pendientes} prompt{pendientes !== 1 ? 's' : ''} encolado
            {pendientes !== 1 ? 's' : ''} sin conexión
          </span>
          {onProcesarPendientes && (
            <button
              type="button"
              onClick={onProcesarPendientes}
              disabled={procesandoPendientes}
              className="text-[11px] font-medium text-brand-300 hover:text-brand-200 disabled:opacity-50"
            >
              {procesandoPendientes ? 'Enviando…' : 'Enviar pendientes'}
            </button>
          )}
        </div>
      )}

      {/* Mensajes — v4.3: SIN botón "Limpiar chat": el canal grupal es el
          histórico compartido del diagrama y no se borra a mano. */}
      <div
        ref={scrollRef}
        className="flex-1 space-y-3 overflow-y-auto p-3"
      >
        {mensajes.length === 0 ? (
          <EmptyChat />
        ) : (
          mensajes.map((m) => (
            <MessageBubble
              key={m.idUI}
              mensaje={m}
              onAplicar={onAplicar}
              disabled={disabled}
            />
          ))
        )}

        {enviando && (
          <div className="flex items-center gap-2 text-xs text-surface-500">
            <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-surface-600 border-t-brand-500" />
            Pensando…
          </div>
        )}
      </div>

      {/* Input */}
      <form
        onSubmit={handleSubmit}
        className="border-t border-surface-800 p-2"
      >
        <div className="flex items-end gap-2">
          <textarea
            value={texto}
            onChange={(e) => setTexto(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void enviar();
              }
            }}
            placeholder="Escribí al canal grupal… (ej: crea la clase Paciente)"
            rows={2}
            disabled={disabled || enviando}
            className="input-base resize-none text-sm"
          />
          <Button
            type="submit"
            variant="primary"
            size="sm"
            loading={enviando}
            disabled={disabled || !texto.trim()}
            title="Enviar"
          >
            <svg
              className="h-4 w-4"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8"
              />
            </svg>
          </Button>
        </div>
      </form>
    </div>
  );
}

// ======================================================================
// Burbuja de mensaje
// ======================================================================
function MessageBubble({
  mensaje,
  onAplicar,
  disabled,
}: {
  mensaje: BurbujaChat;
  onAplicar: (idBurbuja: string) => Promise<void>;
  disabled: boolean;
}) {
  const esUsuario = mensaje.rol === 'USUARIO';
  // Canal grupal (CU16): las burbujas muestran su AUTOR cuando se conoce
  // (otro desarrollador, "Agente Dev" o "Asistente Guía"). Las propias
  // sin autor quedan alineadas a la derecha con el color de "yo".
  const mostrarAutor =
    !esUsuario || (mensaje.autor !== null && mensaje.autor !== undefined);

  return (
    <div className={`flex ${esUsuario ? 'justify-end' : 'justify-start'}`}>
      <div
        className={[
          'max-w-[85%] rounded-lg px-3 py-2 text-sm',
          esUsuario
            ? 'bg-brand-600 text-white'
            : 'border border-surface-800 bg-surface-900 text-surface-200',
        ].join(' ')}
      >
        {mostrarAutor && (
          <p
            className={[
              'mb-1 text-[10px] font-semibold uppercase tracking-wider',
              esUsuario ? 'text-brand-200/80' : 'text-brand-400',
            ].join(' ')}
          >
            {esUsuario ? mensaje.autor : (mensaje.autor ?? 'Agente Dev')}
          </p>
        )}
        <p className="whitespace-pre-wrap break-words">{mensaje.contenido}</p>

        {/* Acciones propuestas (turnos del Agente Dev).
            v4.4: también se muestra la tarjeta cuando la burbuja NO trae
            acciones embebidas pero el backend indica que el turno tiene
            AccionIA PROPUESTA sin resolver (burbujas del WS o del
            historial): al pulsar "Aplicar" el cliente lista las acciones
            por idMensaje. Sin esto, la propuesta del canal grupal quedaba
            inalcanzable y "confirmado" por texto parecía no hacer nada. */}
        {mensaje.rol === 'ASISTENTE' &&
          ((mensaje.acciones && mensaje.acciones.length > 0) ||
            mensaje.tieneAccionesPendientes) && (
          <div className="mt-2 space-y-1.5 border-t border-surface-700/50 pt-2">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-surface-400">
              Acciones propuestas
            </p>
            {mensaje.acciones && mensaje.acciones.length > 0 ? (
              <>
                <p className="text-[10px] text-surface-500">
                  ({mensaje.acciones.length})
                </p>
                <ul className="space-y-1">
                  {mensaje.acciones.map((a, i) => (
                    <li key={i} className="text-xs text-surface-300">
                      • {a.descripcion ?? a.tipo_accion}
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="text-xs text-surface-300">
                {mensaje.aplicada || mensaje.resultadoAplicacion
                  ? '• Las acciones de este turno ya fueron procesadas.'
                  : '• Este turno tiene acciones pendientes de confirmar en el backend.'}
              </p>
            )}

            {!mensaje.aplicada && mensaje.resultadoAplicacion !== 'fallo' && mensaje.resultadoAplicacion !== 'parcial' ? (
              <Button
                size="sm"
                variant="primary"
                className="mt-1 w-full"
                onClick={() => void onAplicar(mensaje.idUI)}
                disabled={disabled}
              >
                Aplicar al diagrama
              </Button>
            ) : null}

            {/* Resultado REAL de la aplicación (v4): antes se mostraba
                "✓ Aplicado" aunque el ejecutor no pudiera aplicar nada. */}
            {mensaje.resultadoAplicacion === 'ok' && (
              <p className="text-[10px] font-medium text-success">
                ✓ Aplicado al diagrama
              </p>
            )}
            {mensaje.resultadoAplicacion === 'parcial' && (
              <div className="mt-1 rounded border border-warning/30 bg-warning/5 p-1.5">
                <p className="text-[10px] font-medium text-warning">
                  ⚠ Aplicado parcialmente
                </p>
                {mensaje.detalleAplicacion && (
                  <p className="mt-0.5 whitespace-pre-wrap text-[10px] text-warning/80">
                    {mensaje.detalleAplicacion}
                  </p>
                )}
              </div>
            )}
            {mensaje.resultadoAplicacion === 'fallo' && (
              <div className="mt-1 rounded border border-danger/30 bg-danger/5 p-1.5">
                <p className="text-[10px] font-medium text-danger">
                  ✗ No se pudo aplicar al diagrama
                </p>
                {mensaje.detalleAplicacion && (
                  <p className="mt-0.5 whitespace-pre-wrap text-[10px] text-danger/80">
                    {mensaje.detalleAplicacion}
                  </p>
                )}
                <p className="mt-1 text-[10px] text-danger/70">
                  Pedile al Agente la acción de nuevo en un mensaje.
                </p>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ======================================================================
// Empty state
// ======================================================================
function EmptyChat() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-4 text-center">
      <div className="flex h-10 w-10 items-center justify-center rounded-full bg-brand-600/20">
        <svg
          className="h-5 w-5 text-brand-400"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={2}
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z"
          />
        </svg>
      </div>
      <p className="text-sm font-medium text-surface-200">
        Canal del Agente Dev
      </p>
      <p className="max-w-[220px] text-xs text-surface-500">
        Chat GRUPAL del diagrama: los desarrolladores y el Agente Dev
        conversan acá; todos ven los mensajes y las respuestas en vivo, y
        la conversación queda guardada como histórico.
      </p>
    </div>
  );
}

export default AIChatPanel;
