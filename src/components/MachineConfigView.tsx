import React, { useState } from 'react';
import {
  ConnectionMode,
  ControllerArchitecture,
  KlipperTelemetry,
  MachineConfig,
} from '../types/cnc';
import { Check, Copy, Link2, Save } from 'lucide-react';

interface MachineConfigViewProps {
  config: MachineConfig;
  telemetry: KlipperTelemetry;
  onSaveConfig: (next: MachineConfig) => void;
  onSwitchMode: (mode: ConnectionMode) => void;
  onConnectMoonraker: (url: string) => void;
}

const SNIPPETS: Record<ControllerArchitecture, { title: string; subtitle: string; code: string }> = {
  klipper_lpc1768: {
    title: 'Klipper Host + LPC1768 MCU + ESP32-S3 RS-422 Bridge',
    subtitle: 'Easiest path: LPC1768 runs standard Klipper MCU; Pi/Linux host drives ESP32-S3 RS-422',
    code: `# 1) Flash standard Klipper firmware to LPC1768 (SKR 1.3/1.4 / Smoothieboard)
# 2) Keep your ESP32-S3 Remote I/O firmware UNCHANGED (set #define LINK_IS_USB 0 for RS-422)
# 3) Add to printer.cfg:

[mcu]
serial: /dev/serial/by-id/usb-Klipper_lpc1768_...

[gcode_arcs]
resolution: 0.2

[stepper_x]
position_min: -500
position_endstop: 0
position_max: 3000

[stepper_y]
position_min: -1000
position_endstop: 500
position_max: 500
homing_positive_dir: True

[stepper_z]
position_min: -10
position_endstop: 180
position_max: 180
homing_positive_dir: True

[pwm_tool spindle]
pin: P2.4
pwm: True
cycle_time: 0.001
shutdown_value: 0
scale: 24000`,
  },
  esp32s3_motion: {
    title: 'ESP32-S3 Motion (FluidNC / GrblHAL) + ESP32-S3 RS-422 Remote I/O',
    subtitle: 'Single-MCU real-time CNC motion (native G54-G59, G81-G83, G41/G42) + RS-422 head link',
    code: `# FluidNC / GrblHAL on ESP32-S3 handles all CNC G-codes natively in C++:
# - G54..G59 WCS, G53, G80..G85 canned drilling, G38.2 probing, G40..G42 cutter comp
# - Dedicated UART2 RS-422 port sends COBS+CRC16 T_SET / T_HEART frames to your
#   existing remote_io_esp32.ino node on the moving head (10m RS-422 @ 460800 baud).

axes:
  x:
    steps_per_mm: 160.0
    max_rate_mm_per_min: 30000
    min_limit_mm: -500
    max_limit_mm: 3000
  y:
    steps_per_mm: 160.0
    max_rate_mm_per_min: 30000
    min_limit_mm: -1000
    max_limit_mm: 500
  z:
    steps_per_mm: 400.0
    max_rate_mm_per_min: 6000
    min_limit_mm: -10
    max_limit_mm: 180`,
  },
  esp32p4_host: {
    title: 'ESP32-P4 Main Controller + ESP32-S3 RS-422 Head Node',
    subtitle: 'High-speed dual-core RISC-V motion + native RMII Ethernet & USB-HS + RS-422 UART',
    code: `// ESP32-P4 Controller Architecture:
// - Core 0: Step/Dir DMA / RMT trajectory interpolator + Moonraker-compatible WebSocket server
// - Core 1: RS-422 UART COBS+CRC16 master polling remote_io_esp32.ino every 10ms
// - Keep remote_io_esp32.ino untouched (#define LINK_IS_USB 0, LINK_BAUD 460800)
// - Connect this Mainsail CNC UI directly over Ethernet WebSocket or Web Serial.`,
  },
};

export const MachineConfigView: React.FC<MachineConfigViewProps> = ({
  config,
  telemetry,
  onSaveConfig,
  onSwitchMode,
  onConnectMoonraker,
}) => {
  const [draft, setDraft] = useState<MachineConfig>(config);
  const [copied, setCopied] = useState(false);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    onSaveConfig(draft);
  };

  const activeSnippet = SNIPPETS[draft.controllerArch];

  const copySnippet = () => {
    navigator.clipboard.writeText(activeSnippet.code).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    });
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      <form
        onSubmit={handleSave}
        className="lg:col-span-7 bg-[#151922] border border-slate-800 rounded-lg p-5 flex flex-col gap-5"
      >
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-100">
              SCM Tech 99L Controller & Quadrant 4 Envelope
            </h2>
            <p className="text-xs text-slate-400">
              Select MCU target, Moonraker WebSocket host, signed travel bounds, and panel size
            </p>
          </div>
          <button
            type="submit"
            className="h-11 px-4 text-sm font-semibold text-white bg-sky-600 hover:bg-sky-500 rounded-md flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
          >
            <Save className="w-3.5 h-3.5" />
            Save Settings
          </button>
        </div>

        {/* Controller Target Architecture */}
        <div className="flex flex-col gap-2">
          <span className="text-xs font-semibold text-slate-200">
            Motion MCU Target Architecture
          </span>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {(
              [
                { id: 'klipper_lpc1768', label: 'LPC1768 + Klipper' },
                { id: 'esp32s3_motion', label: 'ESP32-S3 (FluidNC/GrblHAL)' },
                { id: 'esp32p4_host', label: 'ESP32-P4 + RS-422' },
              ] as Array<{ id: ControllerArchitecture; label: string }>
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setDraft({ ...draft, controllerArch: opt.id })}
                className={`h-11 px-4 text-sm font-medium rounded-md border text-left transition-colors ${
                  draft.controllerArch === opt.id
                    ? 'bg-sky-600/20 border-sky-500 text-sky-200'
                    : 'bg-[#10131b] border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="border border-slate-800 rounded-md p-4 bg-[#10131b] flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-200">Telemetry Source</span>
            <div className="flex items-center gap-1 bg-[#151922] border border-slate-800 rounded-md p-1">
              <button
                type="button"
                onClick={() => onSwitchMode('emulator')}
                className={`h-11 px-4 text-sm font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  telemetry.connectionMode === 'emulator'
                    ? 'bg-sky-600 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Local Klipper Bench
              </button>
              <button
                type="button"
                onClick={() => onSwitchMode('moonraker')}
                className={`h-11 px-4 text-sm font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  telemetry.connectionMode === 'moonraker'
                    ? 'bg-sky-600 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Live Moonraker Host
              </button>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              value={draft.moonrakerUrl}
              onChange={(e) => setDraft({ ...draft, moonrakerUrl: e.target.value })}
              placeholder="http://mainsailos.local:7125"
              className="flex-1 bg-[#0c0f14] border border-slate-700 rounded-md h-11 px-4 text-sm font-mono text-slate-100 focus:outline-none focus:border-sky-500"
            />
            <button
              type="button"
              onClick={() => {
                onSaveConfig(draft);
                onConnectMoonraker(draft.moonrakerUrl);
              }}
              className="h-11 px-4 text-sm font-semibold text-slate-100 bg-[#1a202c] hover:bg-slate-700 border border-slate-700 rounded-md flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
            >
              <Link2 className="w-3.5 h-3.5 text-sky-400" />
              Connect WebSocket
            </button>
          </div>
          <p className="text-[11px] text-slate-400">
            Status: <span className="font-mono text-slate-200">{telemetry.statusMessage}</span>
          </p>
        </div>

        {/* Signed Axis Bounds (Quadrant 4 SCM Tech 99L) */}
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          <label className="flex flex-col gap-1 text-xs">
            <span className="text-slate-400">X Min (mm)</span>
            <input
              type="number"
              value={draft.axisBounds.min.x}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  axisBounds: {
                    ...draft.axisBounds,
                    min: { ...draft.axisBounds.min, x: Number(e.target.value) },
                  },
                })
              }
              className="bg-[#0e1117] border border-slate-700 rounded-md h-11 px-3 text-sm font-mono text-slate-100"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs">
            <span className="text-slate-400">Y Min / Front (mm)</span>
            <input
              type="number"
              value={draft.axisBounds.min.y}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  axisBounds: {
                    ...draft.axisBounds,
                    min: { ...draft.axisBounds.min, y: Number(e.target.value) },
                  },
                })
              }
              className="bg-[#0e1117] border border-slate-700 rounded-md h-11 px-3 text-sm font-mono text-slate-100"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs">
            <span className="text-slate-400">Z Min (mm)</span>
            <input
              type="number"
              value={draft.axisBounds.min.z}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  axisBounds: {
                    ...draft.axisBounds,
                    min: { ...draft.axisBounds.min, z: Number(e.target.value) },
                  },
                })
              }
              className="bg-[#0e1117] border border-slate-700 rounded-md h-11 px-3 text-sm font-mono text-slate-100"
            />
          </label>

          <label className="flex flex-col gap-1 text-xs">
            <span className="text-slate-400">X Max (mm)</span>
            <input
              type="number"
              value={draft.axisBounds.max.x}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  axisBounds: {
                    ...draft.axisBounds,
                    max: { ...draft.axisBounds.max, x: Number(e.target.value) },
                  },
                })
              }
              className="bg-[#0e1117] border border-slate-700 rounded-md h-11 px-3 text-sm font-mono text-slate-100"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs">
            <span className="text-slate-400">Y Max / Rear (mm)</span>
            <input
              type="number"
              value={draft.axisBounds.max.y}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  axisBounds: {
                    ...draft.axisBounds,
                    max: { ...draft.axisBounds.max, y: Number(e.target.value) },
                  },
                })
              }
              className="bg-[#0e1117] border border-slate-700 rounded-md h-11 px-3 text-sm font-mono text-slate-100"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs">
            <span className="text-slate-400">Z Max (mm)</span>
            <input
              type="number"
              value={draft.axisBounds.max.z}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  axisBounds: {
                    ...draft.axisBounds,
                    max: { ...draft.axisBounds.max, z: Number(e.target.value) },
                  },
                })
              }
              className="bg-[#0e1117] border border-slate-700 rounded-md h-11 px-3 text-sm font-mono text-slate-100"
            />
          </label>
        </div>

        {/* Panel Size (Q4) */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <label className="flex flex-col gap-1 text-xs">
            <span className="text-slate-400">Panel Width +X (mm)</span>
            <input
              type="number"
              min={50}
              max={3000}
              value={draft.stockSize.x}
              onChange={(e) =>
                setDraft({ ...draft, stockSize: { ...draft.stockSize, x: Number(e.target.value) } })
              }
              className="bg-[#0e1117] border border-slate-700 rounded-md h-11 px-3 text-sm font-mono text-slate-100"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs">
            <span className="text-slate-400">Panel Depth -Y (mm)</span>
            <input
              type="number"
              min={50}
              max={1000}
              value={draft.stockSize.y}
              onChange={(e) =>
                setDraft({ ...draft, stockSize: { ...draft.stockSize, y: Number(e.target.value) } })
              }
              className="bg-[#0e1117] border border-slate-700 rounded-md h-11 px-3 text-sm font-mono text-slate-100"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs">
            <span className="text-slate-400">Panel Thickness Z (mm)</span>
            <input
              type="number"
              min={1}
              max={180}
              value={draft.stockSize.z}
              onChange={(e) =>
                setDraft({ ...draft, stockSize: { ...draft.stockSize, z: Number(e.target.value) } })
              }
              className="bg-[#0e1117] border border-slate-700 rounded-md h-11 px-3 text-sm font-mono text-slate-100"
            />
          </label>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <label className="flex flex-col gap-1 text-xs">
            <span className="text-slate-400">Spindle Max RPM</span>
            <input
              type="number"
              min={1000}
              max={40000}
              step={500}
              value={draft.spindleMaxRpm}
              onChange={(e) => setDraft({ ...draft, spindleMaxRpm: Number(e.target.value) })}
              className="bg-[#0e1117] border border-slate-700 rounded-md h-11 px-3 text-sm font-mono text-slate-100"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs">
            <span className="text-slate-400">Klipper Spindle Object</span>
            <input
              type="text"
              value={draft.spindleOutputPin}
              onChange={(e) => setDraft({ ...draft, spindleOutputPin: e.target.value })}
              className="bg-[#0e1117] border border-slate-700 rounded-md h-11 px-3 text-sm font-mono text-slate-100"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs">
            <span className="text-slate-400">Z Probe Plate (mm)</span>
            <input
              type="number"
              step={0.1}
              min={0}
              max={50}
              value={draft.probePlateThickness}
              onChange={(e) =>
                setDraft({ ...draft, probePlateThickness: Number(e.target.value) })
              }
              className="bg-[#0e1117] border border-slate-700 rounded-md h-11 px-3 text-sm font-mono text-slate-100"
            />
          </label>
        </div>
      </form>

      <section className="lg:col-span-5 bg-[#151922] border border-slate-800 rounded-lg p-5 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-100">{activeSnippet.title}</h2>
            <p className="text-xs text-slate-400">{activeSnippet.subtitle}</p>
          </div>
          <button
            type="button"
            onClick={copySnippet}
            className="h-11 px-4 text-sm font-medium text-slate-200 bg-[#1a202c] hover:bg-slate-700 border border-slate-700 rounded flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>

        <pre className="bg-[#0c0f14] border border-slate-800 rounded-md p-3.5 text-xs font-mono text-slate-300 overflow-x-auto leading-5">
          {activeSnippet.code}
        </pre>
      </section>
    </div>
  );
};
