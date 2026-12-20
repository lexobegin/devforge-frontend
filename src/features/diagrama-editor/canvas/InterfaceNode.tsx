// src/features/diagrama-editor/canvas/InterfaceNode.tsx
/**
 * Nodo de interfaz UML para React Flow — notación UML 2.5.1 (cap. 10).
 *
 * Renderiza visualmente:
 *   ┌───────────────────────────┐
 *   │ «interface»               │
 *   │ NombreInterfaz            │
 *   ├───────────────────────────┤
 *   │ + operacion(): Tipo       │
 *   └───────────────────────────┘
 *
 * - Esquinas RECTAS y compartimientos, igual que ClassNode (UML 2.5.1).
 * - SIN handles: según el contrato del modelo (RelacionUML solo conecta
 *   clases), las interfaces NO son extremos de relaciones — la
 *   realización se modela clase→clase. Un nodo sin handles no se puede
 *   arrastrar-para-conectar, que es exactamente lo que queremos.
 * - Cierra el modo `add-interface` de CanvasToolbar (antes era un
 *   callejón sin salida: el botón existía pero onPaneClick lo ignoraba).
 *
 * Se registra como tipo `interfaceNode` en DiagramCanvas.
 */

import type { NodeProps, Node } from '@xyflow/react';

import type { InterfazUML } from '@/types';

// ======================================================================
// Tipo de datos que viaja en el nodo
// ======================================================================
export interface InterfaceNodeData extends Record<string, unknown> {
  interfaz: InterfazUML;
  /** Colaborador que la tiene seleccionada, si aplica. */
  seleccionadaPor?: { color: string; nombre: string } | null;
}

export type InterfaceNodeType = Node<InterfaceNodeData, 'interfaceNode'>;

// ======================================================================
// Componente
// ======================================================================
export function InterfaceNode({ data, selected }: NodeProps<InterfaceNodeType>) {
  const { interfaz, seleccionadaPor } = data;
  // Defensivo (misma barrera que ClassNode F58): un payload remoto
  // parcial no debe tumbar el lienzo.
  const operaciones = interfaz.operaciones ?? [];

  return (
    <div
      className={[
        'min-w-[180px] max-w-[260px] rounded-none border-2 bg-surface-900 text-surface-100 shadow-lg',
        selected
          ? 'border-brand-500 ring-2 ring-brand-500/30'
          : 'border-surface-600',
      ].join(' ')}
      style={
        seleccionadaPor
          ? { boxShadow: `0 0 0 2px ${seleccionadaPor.color}` }
          : undefined
      }
    >
      {/* -------- Cabecera: estereotipo + nombre -------- */}
      <div className="border-b border-surface-700 px-3 py-2 text-center">
        <p className="text-[10px] uppercase tracking-wider text-surface-400">
          &laquo;interface&raquo;
        </p>
        <p className="text-sm font-semibold leading-tight text-surface-100">
          {interfaz.nombre}
        </p>
      </div>

      {/* -------- Operaciones declaradas -------- */}
      {operaciones.length > 0 ? (
        <div className="px-3 py-1.5">
          {operaciones.map((op) => (
            <p
              key={op.id}
              className="truncate text-[11px] leading-5 text-surface-300"
              title={`${op.nombre}(): ${op.tipo_retorno}`}
            >
              <span className="mr-1 text-surface-500">+</span>
              <span>{op.nombre}</span>
              <span className="text-surface-500">
                (): {op.tipo_retorno}
              </span>
            </p>
          ))}
        </div>
      ) : (
        <div className="px-3 py-1.5">
          <p className="text-[11px] italic leading-5 text-surface-500">
            sin operaciones
          </p>
        </div>
      )}

      {/* -------- Badge de colaborador -------- */}
      {seleccionadaPor && (
        <div
          className="absolute -top-6 left-0 rounded px-1.5 py-0.5 text-[10px] font-medium text-white"
          style={{ backgroundColor: seleccionadaPor.color }}
        >
          {seleccionadaPor.nombre}
        </div>
      )}
    </div>
  );
}

export default InterfaceNode;
