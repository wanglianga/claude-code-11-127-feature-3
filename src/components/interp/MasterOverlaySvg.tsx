/**
 * MasterOverlaySvg.tsx —— 细/粗母版同坐标系叠加，确认映射后画出对应线。
 *
 * 细体蓝色、粗体琥珀色；对应线区分端点（实线）与控制点（虚线）。
 * 全部在设计空间用与 GlyphSvg 相同的 matrix(s 0 0 -s ox oy) 渲染，轴向一致。
 */

import { useMemo } from 'react';
import type { Glyph } from '../../core/geometry';
import { glyphBounds } from '../../core/geometry';
import { glyphPathData } from '../../core/svg';
import { svgMatrix, type ViewTransform } from '../../core/transform';
import type { CorrespondenceLine } from '../../core/interp/interpolate';
import type { MatchSolution } from '../../core/interp/types';

function unionBounds(a: Glyph, b: Glyph) {
  const ba = glyphBounds(a);
  const bb = glyphBounds(b);
  const bounds = [ba, bb].filter((x): x is NonNullable<typeof x> => Boolean(x));
  if (bounds.length === 0) return { minX: 0, maxX: 1000, minY: 0, maxY: 1000 };
  return {
    minX: Math.min(...bounds.map((x) => x.minX)),
    maxX: Math.max(...bounds.map((x) => x.maxX), a.advance, b.advance),
    minY: Math.min(...bounds.map((x) => x.minY)),
    maxY: Math.max(...bounds.map((x) => x.maxY)),
  };
}

export default function MasterOverlaySvg({
  light,
  bold,
  solution,
  lines,
  size = 320,
}: {
  light: Glyph;
  bold: Glyph;
  solution: MatchSolution | null;
  lines: CorrespondenceLine[];
  size?: number;
}) {
  const view: ViewTransform = useMemo(() => {
    const b = unionBounds(light, bold);
    const pad = 14;
    const designW = b.maxX - Math.min(0, b.minX) || 1000;
    const designH = b.maxY - b.minY || 1000;
    const scale = (size - pad * 2) / Math.max(designW, designH);
    return {
      scale,
      originX: pad - Math.min(0, b.minX) * scale,
      originY: pad + b.maxY * scale,
    };
  }, [light, bold, size]);

  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} style={{ background: '#0b1220', borderRadius: 6 }}>
      <g transform={svgMatrix(view)}>
        <path d={glyphPathData(light)} fill="rgba(96,165,250,0.18)" stroke="#60a5fa" strokeWidth={1.5 / view.scale} fillRule="nonzero" />
        <path d={glyphPathData(bold)} fill="rgba(245,158,11,0.16)" stroke="#f59e0b" strokeWidth={1.5 / view.scale} fillRule="nonzero" />
        {solution &&
          lines.map((ln, i) => (
            <line
              key={i}
              x1={ln.from.x}
              y1={ln.from.y}
              x2={ln.to.x}
              y2={ln.to.y}
              stroke={ln.kind === 'anchor' ? '#34d399' : '#f472b6'}
              strokeWidth={(ln.kind === 'anchor' ? 1 : 0.7) / view.scale}
              strokeDasharray={ln.kind === 'control' ? `${4 / view.scale} ${3 / view.scale}` : undefined}
              opacity={0.85}
            />
          ))}
      </g>
    </svg>
  );
}
