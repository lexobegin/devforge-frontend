// src/features/diagrama-editor/canvas/ClassNode.tsx
/**
 * Nodo de clase UML para React Flow.
 *
 * Renderiza visualmente:
 *   ┌───────────────────────────┐
 *   │ <<stereotype>>            │
 *   │ NombreClase               │  (en cursiva si es_abstracta)
 *   ├───────────────────────────┤
 *   │ - atributo: Tipo          │
 *   │ + otroAtributo: Tipo      │
 *   ├───────────────────────────┤
 *   │ + operacion(): Tipo       │
 *   └───────────────────────────┘
 *
 * Se registra como tipo `classNode` en React Flow.
 *
 * CONTRATO CICLO 2: `clase` es la ClaseUML EMBEBIDA del Diagrama — su id
 * (como los ids de atributos y operaciones) es un str uuid (Id = string),
 * no un int serial. El nodo se posiciona con pos_x/pos_y del diagrama
 * (lo mapea DiagramCanvas, F46).
 */

import { Fragment } from 'react';

import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';

import type { ClaseUML } from '@/types';

// ======================================================================
// Tipo de datos que viaja en el nodo
// ======================================================================
export interface ClassNodeData extends Record<string, unknown> {
  clase: ClaseUML;
  /** Colaborador que la tiene seleccionada, si aplica. */
  seleccionadaPor?: { color: string; nombre: string } | null;
}

export type ClassNodeType = Node<ClassNodeData, 'classNode'>;

// ======================================================================
// Iconos de visibilidad
// ======================================================================
const VIS_SIMBOLO: Record<string, string> = {
  '+': '+',
  '-': '-',
  '#': '#',
  '~': '~',
};

// ======================================================================
// Componente
// ======================================================================
export function ClassNode({ data, selected }: NodeProps<ClassNodeType>) {
  const { clase, seleccionadaPor } = data;
  const abstracta = clase.es_abstracta;
  // FIX F58: defensivo — un payload remoto parcial no debe tumbar el
  // lienzo (el store ya normaliza, esto es la segunda barrera).
  const atributos = clase.atributos ?? [];
  const operaciones = clase.operaciones ?? [];

  return (
    <div
      className={[
        'min-w-[200px] max-w-[280px] rounded-none border-2 bg-surface-900 text-surface-100 shadow-lg',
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
      {/* Handles para relaciones — INVISIBLES y en los 4 lados (fix v2,
          igual que el Ciclo 1): cada lado acepta conexiones de SALIDA
          (source) y de ENTRADA (target), de modo que se puede iniciar o
          recibir una relación desde cualquier punto del rectángulo. El
          punto de anclaje exacto lo calcula RelationshipEdge como la
          intersección de la recta entre centros con el borde de la clase
          (anclaje flotante UML 2.5.1), así que la línea siempre une las
          caras más cercanas y no depende de un handle fijo. */}
      {[Position.Top, Position.Bottom, Position.Left, Position.Right].map(
        (pos) => {
          const idLado =
            pos === Position.Top
              ? 'top'
              : pos === Position.Bottom
                ? 'bottom'
                : pos === Position.Left
                  ? 'left'
                  : 'right';
          return (
            <Fragment key={idLado}>
              <Handle
                type="source"
                position={pos}
                id={`src-${idLado}`}
                className="!h-2.5 !w-2.5 !border-0 !bg-transparent !opacity-0"
                isConnectableStart
              />
              <Handle
                type="target"
                position={pos}
                id={`tgt-${idLado}`}
                className="!h-2.5 !w-2.5 !border-0 !bg-transparent !opacity-0"
                isConnectableEnd
              />
            </Fragment>
          );
        },
      )}

      {/* -------- Cabecera: estereotipo + nombre -------- */}
      <div className="border-b border-surface-700 px-3 py-2 text-center">
        {clase.estereotipo && (
          <p className="text-[10px] uppercase tracking-wider text-surface-400">
            &laquo;{clase.estereotipo}&raquo;
          </p>
        )}
        <p
          className={[
            'text-sm font-semibold leading-tight text-surface-100',
            abstracta ? 'italic' : '',
          ].join(' ')}
        >
          {clase.nombre}
        </p>
      </div>

      {/* -------- Atributos -------- */}
      {atributos.length > 0 && (
        <div className="border-b border-surface-700 px-3 py-1.5">
          {atributos.map((a) => (
            <p
              key={a.id}
              className="truncate text-[11px] leading-5 text-surface-300"
              title={`${a.nombre}: ${a.tipo_dato}`}
            >
              <span className="mr-1 text-surface-500">
                {VIS_SIMBOLO[a.visibilidad] ?? '-'}
              </span>
              <span className={a.es_estatico ? 'underline' : ''}>
                {a.nombre}
              </span>
              <span className="text-surface-500">: {a.tipo_dato}</span>
            </p>
          ))}
        </div>
      )}

      {/* -------- Operaciones -------- */}
      {operaciones.length > 0 && (
        <div className="px-3 py-1.5">
          {operaciones.map((op) => {
            const params = (op.parametros ?? [])
              .map((p) => `${p.nombre}: ${p.tipo_dato}`)
              .join(', ');
            return (
              <p
                key={op.id}
                className="truncate text-[11px] leading-5 text-surface-300"
                title={`${op.nombre}(${params}): ${op.tipo_retorno}`}
              >
                <span className="mr-1 text-surface-500">
                  {VIS_SIMBOLO[op.visibilidad] ?? '+'}
                </span>
                <span className={op.es_estatico ? 'underline' : ''}>
                  {op.nombre}
                </span>
                <span className="text-surface-500">
                  ({params}): {op.tipo_retorno}
                </span>
              </p>
            );
          })}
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

export default ClassNode;
