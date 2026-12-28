import type {
  ConnectorProps,
  ShapeProps,
  StickyProps,
  TemplateObjectBlueprint,
  TextProps,
} from '@synclayer/shared';

interface TemplatePreviewSvgProps {
  blueprints: readonly TemplateObjectBlueprint[];
  className?: string;
}

/**
 * Lightweight vector schematic rendering starter CanvasObject blueprints for template previews.
 */
export function TemplatePreviewSvg({ blueprints, className = '' }: TemplatePreviewSvgProps) {
  return (
    <svg
      viewBox="0 0 860 500"
      className={`bg-dot-grid h-auto w-full rounded-2xl border border-border-subtle bg-[#fcfbfe] ${className}`}
      role="img"
      aria-label="Template layout preview"
    >
      <defs>
        <marker
          id="tpl-arrow"
          markerWidth="8"
          markerHeight="8"
          refX="6"
          refY="3"
          orient="auto"
          markerUnits="strokeWidth"
        >
          <path d="M0,0 L0,6 L6,3 z" fill="#8B5CF6" />
        </marker>
      </defs>

      {blueprints.map((obj, idx) => {
        if (obj.type === 'RECT') {
          const p = obj.props as ShapeProps;
          return (
            <rect
              key={idx}
              x={obj.x}
              y={obj.y}
              width={obj.width}
              height={obj.height}
              rx={p.cornerRadius ?? 8}
              fill={p.fill}
              stroke={p.stroke}
              strokeWidth={p.strokeWidth}
            />
          );
        }
        if (obj.type === 'CIRCLE') {
          const p = obj.props as ShapeProps;
          return (
            <ellipse
              key={idx}
              cx={obj.x + obj.width / 2}
              cy={obj.y + obj.height / 2}
              rx={obj.width / 2}
              ry={obj.height / 2}
              fill={p.fill}
              stroke={p.stroke}
              strokeWidth={p.strokeWidth}
            />
          );
        }
        if (obj.type === 'STICKY') {
          const p = obj.props as StickyProps;
          const firstLine = p.text.split('\n')[0] ?? '';
          return (
            <g key={idx}>
              <rect
                x={obj.x}
                y={obj.y}
                width={obj.width}
                height={obj.height}
                rx={12}
                fill={p.fill}
                stroke="rgba(17,24,55,0.08)"
                strokeWidth={1.5}
              />
              <text
                x={obj.x + 14}
                y={obj.y + 30}
                fill={p.textColor}
                fontSize={Math.min(p.fontSize, 14)}
                fontWeight={600}
              >
                {firstLine.slice(0, 22)}
              </text>
            </g>
          );
        }
        if (obj.type === 'ARROW' || obj.type === 'LINE') {
          const p = obj.props as ConnectorProps;
          return (
            <line
              key={idx}
              x1={p.points[0]}
              y1={p.points[1]}
              x2={p.points[2]}
              y2={p.points[3]}
              stroke={p.stroke}
              strokeWidth={p.strokeWidth}
              markerEnd={obj.type === 'ARROW' ? 'url(#tpl-arrow)' : undefined}
            />
          );
        }
        if (obj.type === 'TEXT') {
          const p = obj.props as TextProps;
          return (
            <text
              key={idx}
              x={p.align === 'center' ? obj.x + obj.width / 2 : obj.x}
              y={obj.y + p.fontSize}
              textAnchor={p.align === 'center' ? 'middle' : 'start'}
              fill={p.fill}
              fontSize={Math.min(p.fontSize, 24)}
              fontWeight={700}
            >
              {p.text}
            </text>
          );
        }
        return null;
      })}
    </svg>
  );
}
