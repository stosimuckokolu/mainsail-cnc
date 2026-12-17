import React from 'react';
import { ActiveHeadTool } from '../types/cnc';

interface ScmHeadPanelProps {
  activeTool: ActiveHeadTool;
  onSelectTool: (tool: ActiveHeadTool) => void;
}

// Boring block layout seen from above (X to the right, Y up), in mm, matching
// the drill positions used by the 3D head model in CncViewport3D:
// 9 vertical drills along X and 5 along Y on a 32 mm pitch.
const V_DRILLS: Array<{ num: number; x: number; y: number }> = [
  ...Array.from({ length: 9 }, (_, i) => ({ num: i + 1, x: 85 + i * 32, y: 15 })),
  ...Array.from({ length: 5 }, (_, j) => ({ num: 10 + j, x: 85, y: 15 + (j + 1) * 32 })),
];

// Side drills: position of the drill body and the direction its bit points.
const H_DRILLS: Array<{ num: number; x: number; y: number; dir: '+X' | '-X' | '+Y' | '-Y' }> = [
  { num: 1, x: 352, y: 47, dir: '+X' },
  { num: 2, x: 352, y: 79, dir: '+X' },
  { num: 3, x: 44, y: 112, dir: '-X' },
  { num: 4, x: 44, y: 144, dir: '-X' },
  { num: 5, x: 175, y: 178, dir: '+Y' },
  { num: 6, x: 207, y: -16, dir: '-Y' },
];

const ARROW: Record<'+X' | '-X' | '+Y' | '-Y', string> = {
  '+X': 'M 15 -6 L 24 0 L 15 6 Z',
  '-X': 'M -15 -6 L -24 0 L -15 6 Z',
  '+Y': 'M -6 -15 L 0 -24 L 6 -15 Z',
  '-Y': 'M -6 15 L 0 24 L 6 15 Z',
};

// SVG y grows downwards, machine Y grows upwards (toward the rear).
const toSvgY = (y: number) => 120 - y;

export const ScmHeadPanel: React.FC<ScmHeadPanelProps> = ({ activeTool, onSelectTool }) => {
  const bigButton = (active: boolean) =>
    `h-12 px-3 text-base font-semibold rounded-lg border transition-colors ${
      active
        ? 'bg-sky-600/25 border-sky-400 text-sky-100'
        : 'bg-[#1a202c] border-slate-700/80 text-slate-300 hover:bg-slate-700/60'
    }`;

  return (
    <section className="bg-[#151922] border border-slate-800 rounded-xl p-4 flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-slate-100">Head Unit</h2>
        <span className="text-sm font-mono font-semibold text-sky-300">{activeTool.label}</span>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => onSelectTool({ mode: 'spindle', index: 0, label: 'Main Spindle (T0)' })}
          className={bigButton(activeTool.mode === 'spindle')}
        >
          Spindle <span className="font-mono text-sm opacity-70">T0</span>
        </button>
        <button
          type="button"
          onClick={() => onSelectTool({ mode: 'saw', index: 0, label: 'Circular Saw (T30)' })}
          className={bigButton(activeTool.mode === 'saw')}
        >
          Saw <span className="font-mono text-sm opacity-70">T30</span>
        </button>
      </div>

      <div className="rounded-lg border border-slate-800 bg-[#0d1016] p-2">
        <svg
          viewBox="12 -90 376 262"
          className="w-full h-auto select-none"
          role="group"
          aria-label="Boring head, top view"
        >
          {/* Boring block outline */}
          <rect x={62} y={toSvgY(200)} width={276} height={196} rx={10} fill="#151a24" stroke="#334155" />

          {/* Axis hint */}
          <g transform="translate(22 158)" className="fill-slate-500" fontSize={11} fontFamily="var(--font-mono)">
            <line x1={0} y1={0} x2={26} y2={0} stroke="#f87171" strokeWidth={2} />
            <text x={30} y={4} fill="#f87171">X</text>
            <line x1={0} y1={0} x2={0} y2={-26} stroke="#34d399" strokeWidth={2} />
            <text x={-4} y={-30} fill="#34d399">Y</text>
          </g>

          {V_DRILLS.map((d) => {
            const active = activeTool.mode === 'v_drill' && activeTool.index === d.num;
            return (
              <g
                key={`v${d.num}`}
                transform={`translate(${d.x} ${toSvgY(d.y)})`}
                className="cursor-pointer"
                role="button"
                aria-label={`Top drill V${d.num} (T${d.num})`}
                aria-pressed={active}
                onClick={() =>
                  onSelectTool({ mode: 'v_drill', index: d.num, label: `Top Drill V${d.num} (T${d.num})` })
                }
              >
                <rect x={-16} y={-16} width={32} height={32} fill="transparent" />
                <circle
                  r={14}
                  fill={active ? '#0891b2' : '#1e2532'}
                  stroke={active ? '#67e8f9' : '#475569'}
                  strokeWidth={active ? 2.5 : 1.5}
                />
                <text
                  textAnchor="middle"
                  dy={4}
                  fontSize={11}
                  fontWeight={active ? 700 : 500}
                  fontFamily="var(--font-mono)"
                  fill={active ? '#ecfeff' : '#cbd5e1'}
                >
                  {d.num}
                </text>
              </g>
            );
          })}

          {H_DRILLS.map((d) => {
            const active = activeTool.mode === 'h_drill' && activeTool.index === d.num;
            const horizontal = d.dir === '+X' || d.dir === '-X';
            return (
              <g
                key={`h${d.num}`}
                transform={`translate(${d.x} ${toSvgY(d.y)})`}
                className="cursor-pointer"
                role="button"
                aria-label={`Side drill H${d.num} ${d.dir} (T${20 + d.num})`}
                aria-pressed={active}
                onClick={() =>
                  onSelectTool({ mode: 'h_drill', index: d.num, label: `Side Drill H${d.num} (T${20 + d.num})` })
                }
              >
                <rect x={-20} y={-16} width={40} height={32} fill="transparent" />
                <rect
                  x={horizontal ? -15 : -13}
                  y={horizontal ? -13 : -15}
                  width={horizontal ? 30 : 26}
                  height={horizontal ? 26 : 30}
                  rx={5}
                  fill={active ? '#0891b2' : '#1e2532'}
                  stroke={active ? '#67e8f9' : '#f59e0b'}
                  strokeWidth={active ? 2.5 : 1.5}
                />
                <path d={ARROW[d.dir]} fill={active ? '#67e8f9' : '#f59e0b'} />
                <text
                  textAnchor="middle"
                  dy={4}
                  fontSize={10}
                  fontWeight={active ? 700 : 500}
                  fontFamily="var(--font-mono)"
                  fill={active ? '#ecfeff' : '#fcd34d'}
                >
                  H{d.num}
                </text>
              </g>
            );
          })}
        </svg>
        <div className="flex items-center justify-between px-1 pt-1 text-xs text-slate-500">
          <span>Top view · tap a drill to select it</span>
          <span className="flex items-center gap-3">
            <span className="flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-full border border-slate-500" /> V1–V14
            </span>
            <span className="flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-sm border border-amber-500" /> H1–H6
            </span>
          </span>
        </div>
      </div>
    </section>
  );
};
