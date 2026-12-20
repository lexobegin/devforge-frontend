// src/features/diagrama-editor/canvas/RelationshipEdge.tsx
/**
 * Arista de relación UML para React Flow — notación UML 2.5.1.
 *
 * Estilo por tipo (spec OMG UML 2.5.1, cap. 11 — Relationships):
 *   - ASOCIACION:     línea RECTA sólida, sin flecha.
 *   - AGREGACION:     línea RECTA sólida + ROMBO VACÍO (◇) pegado al origen.
 *   - COMPOSICION:    línea RECTA sólida + ROMBO LLENO (◆) pegado al origen.
 *   - DEPENDENCIA:    línea RECTA discontinua + flecha abierta al destino.
 *   - GENERALIZACION: línea RECTA sólida + TRIÁNGULO VACÍO al destino.
 *   - REALIZACION:    línea RECTA discontinua + TRIÁNGULO VACÍO al destino.
 *   - Clase de asociación (tabla intermedia M:N, §11.5): línea DISCONTINUA
 *     desde la clase intermedia hasta el punto medio de la asociación
 *     (misma notación que Enterprise Architect).
 *
 * Cambios de la v2 del Ciclo 2 (fix "conectar por cualquier punto"):
 * - ANCLAJE FLOTANTE: la arista ya NO se dibuja de handle fijo a handle
 *   fijo (antes siempre entraba por arriba y salía por abajo). Ahora cada
 *   extremo se calcula como la INTERSECCIÓN de la recta entre los CENTROS
 *   de las dos clases con el BORDE de cada rectángulo: la línea siempre
 *   une las caras más cercanas, se mueva donde se mueva la clase (igual
 *   que EA / StarUML). Los handles del nodo siguen existiendo (para
 *   arrastrar una relación nueva desde cualquier lado) pero son
 *   invisibles.
 * - Conector discontinuo de la CLASE DE ASOCIACIÓN: si la relación tiene
 *   `clase_asociacion_id` (tabla intermedia de la M:N), se dibuja la línea
 *   punteada desde esa clase hasta el punto medio de la asociación
 *   (UML 2.5.1 §11.5).
 *
 * Los ids de los markers son ÚNICOS por arista (`-<edgeId>`): varias
 * aristas conviven en el mismo SVG y un id duplicado haría que el
 * navegador use el primer marker encontrado.
 *
 * CONTRATO CICLO 2: `data.id` es el id de la RelacionUML EMBEBIDA del
 * Diagrama — str uuid (Id = string), no int serial.
 */

import {
  BaseEdge,
  EdgeLabelRenderer,
  getStraightPath,
  useInternalNode,
  useStore,
  type Edge,
  type EdgeProps,
  type InternalNode,
} from '@xyflow/react';

import type { Id, TipoRelacion } from '@/types';

// ======================================================================
// Datos del edge
// ======================================================================
export interface RelationshipEdgeData extends Record<string, unknown> {
  /** Id (uuid) de la RelacionUML embebida del diagrama. */
  id: Id;
  tipo: TipoRelacion;
  multiplicidad_origen?: string | null;
  multiplicidad_destino?: string | null;
  nombre_asociacion?: string | null;
  /** Nombre de rol en el extremo origen (notación UML 2.5.1). */
  rol_origen?: string | null;
  /** Nombre de rol en el extremo destino (notación UML 2.5.1). */
  rol_destino?: string | null;
  /** Clase de asociación (tabla intermedia M:N) unida con línea discontinua. */
  clase_asociacion_id?: Id | null;
}

export type RelationshipEdgeType = Edge<RelationshipEdgeData, 'relationshipEdge'>;

// ======================================================================
// Constantes de notación
// ======================================================================
/** Fondo del lienzo (surface-900): rellena los markers "vacíos". */
const FONDO_LIENZO = '#0f172a';
const COLOR_LINEA = '#94a3b8';
const COLOR_SELECCION = '#818cf8';
const COLOR_CLASE_ASOC = '#64748b';

const TIPO_LABEL: Record<TipoRelacion, string> = {
  ASOCIACION: '',
  AGREGACION: '',
  COMPOSICION: '',
  DEPENDENCIA: 'depende',
  GENERALIZACION: 'hereda',
  REALIZACION: 'implementa',
};

// ======================================================================
// Geometría: rectángulos y puntos de anclaje sobre el borde
// ======================================================================
interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Punto {
  x: number;
  y: number;
}

/** Rectángulo absoluto de un nodo (posición en coordenadas del flujo). */
function rectDeNodo(nodo: InternalNode | undefined): Rect | null {
  if (!nodo) return null;
  const pos = nodo.internals?.positionAbsolute;
  if (!pos) return null;
  const w = nodo.measured?.width ?? 220;
  const h = nodo.measured?.height ?? 90;
  return { x: pos.x, y: pos.y, w, h };
}

function centro(r: Rect): Punto {
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}

/**
 * Punto donde la recta centro→`hacia` sale del rectángulo (intersección
 * con el borde). Es el anclaje UML estándar: la línea toca la cara de la
 * clase que mira hacia la otra clase.
 */
function puntoEnBorde(rect: Rect, hacia: Punto): Punto {
  const c = centro(rect);
  let dx = hacia.x - c.x;
  let dy = hacia.y - c.y;
  if (dx === 0 && dy === 0) {
    dx = 1;
    dy = 0;
  }
  const escalaX = dx !== 0 ? rect.w / 2 / Math.abs(dx) : Infinity;
  const escalaY = dy !== 0 ? rect.h / 2 / Math.abs(dy) : Infinity;
  const escala = Math.min(escalaX, escalaY);
  return { x: c.x + dx * escala, y: c.y + dy * escala };
}

function lerp(a: Punto, b: Punto, t: number): Punto {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

// ======================================================================
// Componente
// ======================================================================
export function RelationshipEdge({
  id,
  source,
  target,
  data,
  selected,
}: EdgeProps<RelationshipEdgeType>) {
  // --------------------------------------------------------------
  // Anclaje flotante: rectángulos REALES de origen y destino
  // --------------------------------------------------------------
  const nodoOrigen = useInternalNode(source);
  const nodoDestino = useInternalNode(target);

  // Nodo de la clase de asociación (tabla intermedia), si la hay
  const claseAsocId = data?.clase_asociacion_id ?? null;
  const nodoClaseAsoc = useStore((s) =>
    claseAsocId ? s.nodeLookup.get(`clase-${claseAsocId}`) : undefined
  );

  const rectOrigen = rectDeNodo(nodoOrigen);
  const rectDestino = rectDeNodo(nodoDestino);
  if (!rectOrigen || !rectDestino) return null;

  // Anclajes: cada línea sale/entra por la cara más cercana de cada clase
  const centroOrigen = centro(rectOrigen);
  const centroDestino = centro(rectDestino);
  const pOrigen = puntoEnBorde(rectOrigen, centroDestino);
  const pDestino = puntoEnBorde(rectDestino, centroOrigen);

  // Línea RECTA (notación UML 2.5.1) entre los puntos del borde
  const [edgePath, labelX, labelY] = getStraightPath({
    sourceX: pOrigen.x,
    sourceY: pOrigen.y,
    targetX: pDestino.x,
    targetY: pDestino.y,
  });

  const tipo = data?.tipo ?? 'ASOCIACION';
  const color = selected ? COLOR_SELECCION : COLOR_LINEA;

  // ------------------------------------------------------------------
  // Markers por tipo (ids ÚNICOS por arista)
  // ------------------------------------------------------------------
  const idTriangulo = `uml-triangulo-${id}`;
  const idRomboLleno = `uml-rombo-lleno-${id}`;
  const idRomboVacio = `uml-rombo-vacio-${id}`;
  const idFlechaAbierta = `uml-flecha-${id}`;

  const dash =
    tipo === 'DEPENDENCIA' || tipo === 'REALIZACION' ? '5,5' : undefined;

  let markerEnd: string | undefined;
  let markerStart: string | undefined;

  switch (tipo) {
    case 'GENERALIZACION':
    case 'REALIZACION':
      // Triángulo VACÍO apuntando al destino (superinterfaz / padre).
      markerEnd = `url(#${idTriangulo})`;
      break;
    case 'DEPENDENCIA':
      // Flecha abierta (chevron) al destino.
      markerEnd = `url(#${idFlechaAbierta})`;
      break;
    case 'AGREGACION':
      // Rombo VACÍO pegado a la clase ORIGEN (el "todo").
      markerStart = `url(#${idRomboVacio})`;
      break;
    case 'COMPOSICION':
      // Rombo LLENO pegado a la clase ORIGEN (el "todo").
      markerStart = `url(#${idRomboLleno})`;
      break;
    default:
      break; // ASOCIACION: línea simple sin flechas
  }

  // ------------------------------------------------------------------
  // Posiciones de etiquetas sobre la línea recta (desde el BORDE)
  // ------------------------------------------------------------------
  const posMultiplicidadOrigen = lerp(pOrigen, pDestino, 0.26);
  const posMultiplicidadDestino = lerp(pOrigen, pDestino, 0.74);
  const posRolOrigen = lerp(pOrigen, pDestino, 0.1);
  const posRolDestino = lerp(pOrigen, pDestino, 0.9);

  // -------- Clase de asociación (línea discontinua al punto medio) ----
  const rectAsoc = rectDeNodo(nodoClaseAsoc);
  const puntoAsoc =
    rectAsoc !== null
      ? puntoEnBorde(rectAsoc, { x: labelX, y: labelY })
      : null;
  const pathClaseAsoc =
    puntoAsoc !== null
      ? `M ${puntoAsoc.x},${puntoAsoc.y} L ${labelX},${labelY}`
      : null;

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        style={{
          stroke: color,
          strokeWidth: selected ? 2 : 1.5,
          strokeDasharray: dash,
        }}
        markerEnd={markerEnd}
        markerStart={markerStart}
      />

      {/* Conector discontinuo de la clase de asociación (UML 2.5.1 §11.5):
          une la clase intermedia con el punto medio de la asociación. */}
      {pathClaseAsoc && (
        <path
          d={pathClaseAsoc}
          fill="none"
          stroke={selected ? COLOR_SELECCION : COLOR_CLASE_ASOC}
          strokeWidth={1.5}
          strokeDasharray="5,4"
          className="react-flow__edge-path"
        />
      )}

      <EdgeLabelRenderer>
        {/* -------- Nombre de asociación / etiqueta central -------- */}
        {(TIPO_LABEL[tipo] || data?.nombre_asociacion) && (
          <div
            className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded bg-surface-900 px-1.5 py-0.5 text-[10px] text-surface-300 ring-1 ring-surface-700"
            style={{
              transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
            }}
          >
            {data?.nombre_asociacion || TIPO_LABEL[tipo]}
          </div>
        )}

        {/* -------- Multiplicidad origen -------- */}
        {data?.multiplicidad_origen && (
          <div
            className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded bg-surface-900 px-1 text-[9px] font-medium text-surface-400"
            style={{
              transform: `translate(-50%, -50%) translate(${posMultiplicidadOrigen.x}px,${posMultiplicidadOrigen.y}px)`,
            }}
          >
            {data.multiplicidad_origen}
          </div>
        )}

        {/* -------- Multiplicidad destino -------- */}
        {data?.multiplicidad_destino && (
          <div
            className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded bg-surface-900 px-1 text-[9px] font-medium text-surface-400"
            style={{
              transform: `translate(-50%, -50%) translate(${posMultiplicidadDestino.x}px,${posMultiplicidadDestino.y}px)`,
            }}
          >
            {data.multiplicidad_destino}
          </div>
        )}

        {/* -------- Nombre de rol origen (junto a la clase origen) -------- */}
        {data?.rol_origen && (
          <div
            className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded bg-surface-900 px-1 text-[9px] italic text-surface-400"
            style={{
              transform: `translate(-50%, -50%) translate(${posRolOrigen.x}px,${posRolOrigen.y - 11}px)`,
            }}
          >
            {data.rol_origen}
          </div>
        )}

        {/* -------- Nombre de rol destino (junto a la clase destino) -------- */}
        {data?.rol_destino && (
          <div
            className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded bg-surface-900 px-1 text-[9px] italic text-surface-400"
            style={{
              transform: `translate(-50%, -50%) translate(${posRolDestino.x}px,${posRolDestino.y - 11}px)`,
            }}
          >
            {data.rol_destino}
          </div>
        )}
      </EdgeLabelRenderer>

      {/* ----------------------------------------------------------------
          Markers SVG (únicos por arista). fill = fondo del lienzo para
          los markers "vacíos" (triángulo de generalización, rombo de
          agregación): así se ven HUECOS sobre el canvas oscuro.
          ---------------------------------------------------------------- */}
      <defs>
        {/* Triángulo vacío: generalización / realización (al destino) */}
        <marker
          id={idTriangulo}
          viewBox="0 0 20 20"
          refX="19"
          refY="10"
          markerWidth="16"
          markerHeight="16"
          markerUnits="userSpaceOnUse"
          orient="auto"
        >
          <path
            d="M 1 1.5 L 19 10 L 1 18.5 Z"
            fill={FONDO_LIENZO}
            stroke={color}
            strokeWidth="1.5"
            strokeLinejoin="miter"
          />
        </marker>

        {/* Rombo LLENO: composición (pegado al origen) */}
        <marker
          id={idRomboLleno}
          viewBox="0 0 12 8"
          refX="12"
          refY="4"
          markerWidth="13"
          markerHeight="9"
          markerUnits="userSpaceOnUse"
          orient="auto-start-reverse"
        >
          <path
            d="M 0 4 L 6 0.5 L 12 4 L 6 7.5 Z"
            fill={color}
            stroke={color}
            strokeWidth="1"
            strokeLinejoin="miter"
          />
        </marker>

        {/* Rombo VACÍO: agregación (pegado al origen) */}
        <marker
          id={idRomboVacio}
          viewBox="0 0 12 8"
          refX="12"
          refY="4"
          markerWidth="13"
          markerHeight="9"
          markerUnits="userSpaceOnUse"
          orient="auto-start-reverse"
        >
          <path
            d="M 0 4 L 6 0.5 L 12 4 L 6 7.5 Z"
            fill={FONDO_LIENZO}
            stroke={color}
            strokeWidth="1.2"
            strokeLinejoin="miter"
          />
        </marker>

        {/* Flecha abierta: dependencia (al destino) */}
        <marker
          id={idFlechaAbierta}
          viewBox="0 0 12 12"
          refX="11"
          refY="6"
          markerWidth="11"
          markerHeight="11"
          markerUnits="userSpaceOnUse"
          orient="auto"
        >
          <path
            d="M 1 1 L 11 6 L 1 11"
            fill="none"
            stroke={color}
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </marker>
      </defs>
    </>
  );
}

export default RelationshipEdge;
