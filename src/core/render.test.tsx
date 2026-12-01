/**
 * render.test.tsx —— 无浏览器的 React 服务端渲染冒烟。
 * 渲染不依赖 Canvas/IndexedDB 的 SVG 组件，校验真实 Q 曲线路径与样句排版输出。
 */

import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import GlyphSvg from '../components/GlyphSvg';
import SampleLine from '../components/SampleLine';
import MasterOverlaySvg from '../components/interp/MasterOverlaySvg';
import { makeRing, makeSquare } from './samples';
import { makeThreeHolePair } from './interp/sampleMasters';
import { validateMasters } from './interp/admission';
import { matchBranchBound } from './interp/matching';
import { correspondenceLines } from './interp/interpolate';
import { glyphPathData } from './svg';

describe('React 组件服务端渲染', () => {
  it('GlyphSvg 输出含 quadratic 路径与 nonzero 规则', () => {
    const ring = makeRing();
    const html = renderToStaticMarkup(<GlyphSvg glyph={ring} size={96} />);
    expect(html).toContain('<svg');
    expect(html).toContain('fill-rule="nonzero"');
    expect(html).toContain('Q ');
    // 与直接生成的路径数据一致（真实曲线，非折线）
    expect(html).toContain(glyphPathData(ring).slice(0, 20));
  });

  it('SampleLine 按字宽推进渲染多个字形', () => {
    const glyphs = [makeRing('O'), makeSquare('S')];
    const html = renderToStaticMarkup(<SampleLine glyphs={glyphs} text="OS" height={80} />);
    expect(html).toContain('<svg');
    // 两个字形各一条 path
    expect(html.match(/<path/g)?.length).toBe(2);
    // 第二个字形带 translate 推进
    expect(html).toContain('translate(');
  });

  it('环形渲染为两个子路径（外框+内孔）', () => {
    const ring = makeRing();
    const html = renderToStaticMarkup(<GlyphSvg glyph={ring} />);
    // 两个 M（moveto）对应两个独立轮廓
    expect((html.match(/M /g) ?? []).length).toBe(2);
  });

  it('母版叠加组件渲染双路径与对应线（确认映射后）', () => {
    const pair = makeThreeHolePair();
    const report = validateMasters(pair.light, pair.bold);
    const sol = matchBranchBound(report, []).solution;
    const lines = correspondenceLines(pair.light, pair.bold, sol);
    const html = renderToStaticMarkup(
      <MasterOverlaySvg light={pair.light} bold={pair.bold} solution={sol} lines={lines} />,
    );
    expect(html).toContain('<svg');
    // 细、粗两个母版各一条 path
    expect(html.match(/<path/g)?.length).toBe(2);
    // 对应线数量 = 端点+控制点（4 轮廓 × 4 段 × 2 = 32）
    expect(html.match(/<line/g)?.length).toBe(32);
  });
});
