import React, { useState } from 'react';
import { RemoteIoSnapshot } from '../types/cnc';
import { NUM_CH, PIN_MAP } from '../services/remoteIoClient';
import { Download, PlugZap, ShieldAlert, Unplug } from 'lucide-react';

interface RemoteIoPanelProps {
  snapshot: RemoteIoSnapshot;
  webSerialSupported: boolean;
  onConnectWebSerial: (baudRate: number) => void;
  onDisconnectWebSerial: () => void;
  onToggleOutput: (ch: number, nextOn: boolean) => void;
  onToggleBenchInput: (ch: number) => void;
  onAllOff: () => void;
  onDownloadCfg: () => void;
}

function pinLabel(pin: number): string {
  if (pin === 255) return '--';
  if (pin === 254) return 'PCF8574';
  return `GPIO${pin}`;
}

export const RemoteIoPanel: React.FC<RemoteIoPanelProps> = ({
  snapshot,
  webSerialSupported,
  onConnectWebSerial,
  onDisconnectWebSerial,
  onToggleOutput,
  onToggleBenchInput,
  onAllOff,
  onDownloadCfg,
}) => {
  const [baud, setBaud] = useState<number>(115200);

  const forcedSafe = (snapshot.flags & 0x01) !== 0;
  const ruleTrip = (snapshot.flags & 0x04) !== 0;
  const pcfOutOk = (snapshot.flags & 0x20) !== 0;
  const pcfInOk = (snapshot.flags & 0x40) !== 0;

  const maskText = (mask: bigint): string => {
    const out: string[] = [];
    for (let ch = 0; ch < NUM_CH; ch++) {
      if ((mask >> BigInt(ch)) & 1n) {
        out.push(snapshot.names[ch] || `CH${ch}`);
      }
    }
    return out.join(', ');
  };

  const activeChannels: number[] = [];
  for (let ch = 0; ch < NUM_CH; ch++) {
    if ((snapshot.activeMask >> BigInt(ch)) & 1n) {
      activeChannels.push(ch);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      {/* Top Link & Watchdog Status Bar */}
      <section className="bg-[#151922] border border-slate-800 rounded-lg p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2.5">
            <h2 className="text-base font-semibold text-slate-100">
              ESP32-S3 Head Remote I/O (RS-422 Protocol v2)
            </h2>
            <span className="text-xs font-mono text-sky-300">
              {snapshot.transport === 'webserial' ? 'Live Hardware Link' : 'Bench Emulator'}
            </span>
          </div>
          <p className="text-xs font-mono text-slate-400">
            {snapshot.statusText} · RX {snapshot.rxOk} ok / {snapshot.rxBad} bad ·{' '}
            {forcedSafe ? 'SAFE STATE' : 'ACTIVE'} · PCF OUT {pcfOutOk ? 'OK' : 'OFFLINE'} · PCF IN{' '}
            {pcfInOk ? 'OK' : 'OFFLINE'} · Last ACK: {snapshot.lastAckMessage}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={baud}
            onChange={(e) => setBaud(Number(e.target.value))}
            disabled={snapshot.transport === 'webserial'}
            className="bg-[#0e1117] border border-slate-700 rounded px-2.5 py-2 text-xs font-mono text-slate-200"
          >
            {[115200, 230400, 460800, 921600].map((b) => (
              <option key={b} value={b}>
                {b} baud
              </option>
            ))}
          </select>

          {snapshot.transport === 'webserial' ? (
            <button
              type="button"
              onClick={onDisconnectWebSerial}
              className="px-3.5 py-2 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-500 rounded flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
            >
              <Unplug className="w-3.5 h-3.5" />
              Disconnect Serial
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onConnectWebSerial(baud)}
              disabled={!webSerialSupported}
              className="px-3.5 py-2 text-xs font-semibold text-white bg-sky-600 hover:bg-sky-500 disabled:opacity-40 rounded flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
              title={
                webSerialSupported
                  ? 'Connect directly to ESP32-S3 USB or RS-422 adapter'
                  : 'Web Serial requires Chrome/Edge over HTTPS or localhost'
              }
            >
              <PlugZap className="w-3.5 h-3.5" />
              Connect ESP32-S3 Serial
            </button>
          )}

          <button
            type="button"
            onClick={onAllOff}
            className="px-3 py-2 text-xs font-medium text-slate-200 bg-[#1a202c] hover:bg-slate-700 border border-slate-700 rounded transition-colors whitespace-nowrap shrink-0"
          >
            All Outputs Off
          </button>

          <button
            type="button"
            onClick={onDownloadCfg}
            className="px-3 py-2 text-xs font-medium text-slate-200 bg-[#1a202c] hover:bg-slate-700 border border-slate-700 rounded flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5 text-sky-400" />
            Export remote_io.cfg
          </button>
        </div>
      </section>

      {ruleTrip && (
        <div className="bg-rose-950/50 border border-rose-700/70 rounded-lg px-4 py-3 flex items-center gap-3 text-xs text-rose-200">
          <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0" />
          <span>
            Interlock rule tripped: a gated head output was active when its required sensor dropped.
            All outputs were forced to the safe state.
          </span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* 48-Channel Table */}
        <section className="lg:col-span-7 bg-[#151922] border border-slate-800 rounded-lg p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-100">
              48-Channel Head I/O Matrix (GPIO + 2× PCF8574T)
            </h3>
            <span className="text-xs text-slate-400">
              0..31 Native · 32..39 PCF OUT (0x20) · 40..47 PCF IN (0x21)
            </span>
          </div>

          <div className="border border-slate-800 rounded-md overflow-hidden bg-[#10131b] max-h-[540px] overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#141822] text-slate-400 border-b border-slate-800 sticky top-0">
                <tr>
                  <th className="py-2 px-3 font-medium">Ch</th>
                  <th className="py-2 px-3 font-medium">Pin</th>
                  <th className="py-2 px-3 font-medium">Signal Name</th>
                  <th className="py-2 px-3 font-medium">Dir</th>
                  <th className="py-2 px-3 font-medium">State</th>
                  <th className="py-2 px-3 font-medium text-right">Control</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {activeChannels.map((ch) => {
                  const bit = 1n << BigInt(ch);
                  const isOut = (snapshot.dirMask & bit) !== 0n;
                  const isOn = isOut
                    ? (snapshot.outputsMask & bit) !== 0n
                    : (snapshot.inputsMask & bit) !== 0n;
                  const name = snapshot.names[ch] || `CH_${ch}`;
                  const bankTag =
                    ch >= 40 ? 'PCF IN' : ch >= 32 ? 'PCF OUT' : pinLabel(PIN_MAP[ch]);
                  return (
                    <tr key={ch} className="hover:bg-slate-800/35 transition-colors">
                      <td className="py-2 px-3 font-mono text-slate-400">{ch}</td>
                      <td className="py-2 px-3 font-mono text-slate-400">{bankTag}</td>
                      <td className="py-2 px-3 font-mono text-slate-200">{name}</td>
                      <td className="py-2 px-3 font-mono text-slate-400">
                        {isOut ? 'OUT' : 'IN'}
                      </td>
                      <td className="py-2 px-3 font-mono">
                        <span
                          className={
                            isOn
                              ? isOut
                                ? 'text-sky-400 font-semibold'
                                : 'text-emerald-400 font-semibold'
                              : 'text-slate-500'
                          }
                        >
                          {isOn ? 'ACTIVE' : 'OFF'}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-right">
                        {isOut ? (
                          <button
                            type="button"
                            onClick={() => onToggleOutput(ch, !isOn)}
                            className={`px-2.5 py-1 text-[11px] font-mono rounded border transition-colors ${
                              isOn
                                ? 'bg-sky-600/30 border-sky-500 text-sky-200'
                                : 'bg-[#1a202c] border-slate-700 text-slate-300 hover:text-white'
                            }`}
                          >
                            {isOn ? 'Turn Off' : 'Energize'}
                          </button>
                        ) : snapshot.transport === 'bench' ? (
                          <button
                            type="button"
                            onClick={() => onToggleBenchInput(ch)}
                            className="px-2.5 py-1 text-[11px] font-mono rounded border bg-[#141923] border-slate-700/80 text-slate-300 hover:text-white transition-colors"
                          >
                            Sim Toggle
                          </button>
                        ) : (
                          <span className="text-[11px] text-slate-500 font-mono">Sensor</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        {/* Exclusive Groups & Interlock Rules */}
        <div className="lg:col-span-5 flex flex-col gap-5">
          <section className="bg-[#151922] border border-slate-800 rounded-lg p-4 flex flex-col gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-100">
                Interlock Rules (Hardware-Enforced)
              </h3>
              <p className="text-xs text-slate-400">
                Gated head solenoids only fire while required inputs are active
              </p>
            </div>

            <div className="space-y-2">
              {snapshot.rules.map((r, idx) => {
                if (r.gated === 0n) return null;
                const miss =
                  (r.reqIn & ~snapshot.inputsMask) | (r.reqOut & ~snapshot.outputsMask);
                const open = miss === 0n;
                return (
                  <div
                    key={idx}
                    className="border border-slate-800 rounded-md p-3 bg-[#10131b] flex flex-col gap-1 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-slate-200">
                        Rule {idx}
                      </span>
                      <span
                        className={`font-mono font-semibold ${
                          open ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {open ? 'OPEN (allowed)' : `BLOCKED: ${maskText(miss)}`}
                      </span>
                    </div>
                    <div className="font-mono text-[11px] text-slate-400">
                      Gated: <span className="text-slate-200">{maskText(r.gated)}</span>
                    </div>
                    {r.reqIn !== 0n && (
                      <div className="font-mono text-[11px] text-slate-400">
                        Needs IN: <span className="text-slate-200">{maskText(r.reqIn)}</span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          <section className="bg-[#151922] border border-slate-800 rounded-lg p-4 flex flex-col gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-100">
                Exclusive Groups (At Most One Active)
              </h3>
              <p className="text-xs text-slate-400">
                Prevents dual-cylinder conflicts (e.g. SAW_EXTEND vs SAW_RETRACT)
              </p>
            </div>

            <div className="space-y-2">
              {snapshot.groups.map((g, idx) => {
                if (!g.mask && !g.name) return null;
                return (
                  <div
                    key={idx}
                    className="border border-slate-800 rounded-md p-3 bg-[#10131b] text-xs flex flex-col gap-1"
                  >
                    <span className="font-mono font-semibold text-sky-300">
                      {g.name || `GROUP_${idx}`}
                    </span>
                    <span className="font-mono text-[11px] text-slate-300 break-words">
                      {maskText(g.mask)}
                    </span>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
