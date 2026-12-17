import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActiveTab,
  ConsoleEntry,
  GCodeFileItem,
  KlipperTelemetry,
  MachineConfig,
  ParsedGCode,
  RemoteIoSnapshot,
  WcsName,
} from './types/cnc';
import { parseGCode } from './utils/gcodeParser';
import { SAMPLE_GCODE_FILES } from './utils/sampleGcode';
import { KlipperCncEngine } from './services/klipperCncEngine';
import { createScmDefaultSnapshot } from './services/remoteIoClient';
import { CncViewport3D, CncViewportHandle } from './components/CncViewport3D';
import { DroPanel } from './components/DroPanel';
import { JogPanel } from './components/JogPanel';
import { ScmHeadPanel } from './components/ScmHeadPanel';
import { JobControlPanel } from './components/JobControlPanel';
import { ConsolePanel } from './components/ConsolePanel';
import { FilesView } from './components/FilesView';
import { MachineConfigView } from './components/MachineConfigView';
import { RemoteIoPanel } from './components/RemoteIoPanel';
import { OctagonAlert, RotateCcw } from 'lucide-react';

const INITIAL_CONFIG: MachineConfig = {
  name: 'SCM Tech 99L (Klipper Retrofit)',
  controllerArch: 'klipper_lpc1768',
  moonrakerUrl: 'http://mainsailos.local:7125',
  axisBounds: {
    min: { x: -500, y: -1000, z: -10 },
    max: { x: 3000, y: 500, z: 180 },
  },
  spindleMaxRpm: 24000,
  spindleOutputPin: 'output_pin spindle',
  defaultRapidFeed: 14000,
  defaultCutFeed: 4500,
  probePlateThickness: 12.0,
  stockEnabled: true,
  stockSize: { x: 900, y: 600, z: 22 },
};

const INITIAL_TELEMETRY: KlipperTelemetry = {
  connectionMode: 'emulator',
  connectionStatus: 'connected',
  statusMessage: 'SCM Tech 99L Klipper Motion Planner active',
  machineState: 'homed',
  homedAxes: { x: true, y: true, z: true },
  machinePos: { x: 0, y: 0, z: 67 },
  workPos: { x: 0, y: 0, z: 45 },
  activeWcs: 'G54',
  wcsOffsets: {
    G54: { x: 0, y: 0, z: 22 },
    G55: { x: 1400, y: 0, z: 22 },
    G56: { x: 0, y: -500, z: 22 },
    G57: { x: 300, y: -150, z: 22 },
    G58: { x: 1000, y: -200, z: 22 },
    G59: { x: 2000, y: -200, z: 22 },
  },
  liveVelocity: 0,
  feedrateOverride: 100,
  spindleRpm: 0,
  spindleTargetRpm: 0,
  spindleOverride: 100,
  activeTool: { mode: 'spindle', index: 0, label: 'Main Spindle (T0)' },
  modals: {
    motionMode: 0,
    plane: 17,
    distanceMode: 90,
    arcIjkMode: 91.1,
    units: 21,
    feedMode: 94,
    wcs: 'G54',
    cutterComp: 40,
    toolLengthComp: 49,
    retractMode: 98,
    spindleState: 'M5',
    coolantMist: false,
    coolantFlood: false,
    activeH: 0,
    activeD: 0,
  },
  activeLineIndex: -1,
  jobProgress: 0,
  jobFilename: SAMPLE_GCODE_FILES[0].name,
  jobElapsedSec: 0,
  isJobRunning: false,
  isJobPaused: false,
  klipperVersion: 'v0.12.0-scm-tech99l',
};

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('dashboard');
  const [railTab, setRailTab] = useState<'jog' | 'head' | 'job' | 'console'>('jog');
  const [config, setConfig] = useState<MachineConfig>(INITIAL_CONFIG);
  const [telemetry, setTelemetry] = useState<KlipperTelemetry>(INITIAL_TELEMETRY);
  const [files, setFiles] = useState<GCodeFileItem[]>(SAMPLE_GCODE_FILES);
  const [activeFilename, setActiveFilename] = useState<string | null>(
    SAMPLE_GCODE_FILES[0].name,
  );
  const [activeGcodeContent, setActiveGcodeContent] = useState<string>(
    SAMPLE_GCODE_FILES[0].content ?? '',
  );
  const [consoleEntries, setConsoleEntries] = useState<ConsoleEntry[]>([
    {
      id: 'boot-1',
      timestamp: new Date().toTimeString().slice(0, 8),
      direction: 'info',
      text: 'SCM Tech 99L ready (Q4: X -500..3000, Y +500..-1000, Z +180..-10). Run job or test head tools.',
    },
  ]);
  const [liveTraceCount, setLiveTraceCount] = useState(0);
  const [remoteIo, setRemoteIo] = useState<RemoteIoSnapshot>(() => createScmDefaultSnapshot());

  const viewportRef = useRef<CncViewportHandle | null>(null);
  const engineRef = useRef<KlipperCncEngine | null>(null);
  const traceCountRef = useRef(0);
  const lastTraceUiUpdateRef = useRef(0);

  const parsedGCode = useMemo<ParsedGCode | null>(() => {
    if (!activeGcodeContent.trim()) return null;
    return parseGCode(
      activeGcodeContent,
      config.defaultRapidFeed,
      config.defaultCutFeed,
    );
  }, [activeGcodeContent, config.defaultRapidFeed, config.defaultCutFeed]);

  useEffect(() => {
    const engine = new KlipperCncEngine(INITIAL_CONFIG, {
      onTelemetry: (next) => {
        setTelemetry(next);
      },
      onRemoteIo: (snap) => {
        setRemoteIo(snap);
      },
      onLiveTrace: (seg) => {
        viewportRef.current?.appendLiveSegment(seg);
        traceCountRef.current += 1;
        const now = performance.now();
        if (now - lastTraceUiUpdateRef.current > 120) {
          lastTraceUiUpdateRef.current = now;
          setLiveTraceCount(traceCountRef.current);
        }
      },
      onClearLiveTrace: () => {
        viewportRef.current?.clearLiveTrace();
        traceCountRef.current = 0;
        setLiveTraceCount(0);
      },
      onConsoleEntry: (entry) => {
        setConsoleEntries((prev) => [...prev.slice(-199), entry]);
      },
    });
    engineRef.current = engine;
    setTelemetry(engine.getTelemetry());
    setRemoteIo(engine.getRemoteIoClient().getSnapshot());

    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (parsedGCode && engineRef.current) {
      engineRef.current.setJobPreview(activeFilename, parsedGCode);
    }
  }, [parsedGCode, activeFilename]);

  const handleSaveConfig = useCallback((next: MachineConfig) => {
    setConfig(next);
    engineRef.current?.updateConfig(next);
  }, []);

  const handleStartJob = useCallback(() => {
    if (!parsedGCode || !activeFilename) return;
    engineRef.current?.startJob(activeFilename, parsedGCode, activeGcodeContent);
  }, [parsedGCode, activeFilename, activeGcodeContent]);

  const handleSelectFile = useCallback(
    async (file: GCodeFileItem, autoStart = false) => {
      let content = file.content;
      if (!content && file.source === 'moonraker' && engineRef.current) {
        try {
          content = await engineRef.current
            .getMoonrakerClient()
            .fetchGcodeContent(file.name);
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Failed to fetch file';
          setConsoleEntries((prev) => [
            ...prev,
            {
              id: `err-${Date.now()}`,
              timestamp: new Date().toTimeString().slice(0, 8),
              direction: 'error',
              text: msg,
            },
          ]);
          return;
        }
      }
      if (!content) return;
      setActiveFilename(file.name);
      setActiveGcodeContent(content);
      setActiveTab('dashboard');

      if (autoStart) {
        const parsed = parseGCode(content, config.defaultRapidFeed, config.defaultCutFeed);
        engineRef.current?.startJob(file.name, parsed, content);
      }
    },
    [config.defaultRapidFeed, config.defaultCutFeed],
  );

  const handleUploadLocalFile = useCallback((file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      const content = String(reader.result ?? '');
      const item: GCodeFileItem = {
        name: file.name,
        sizeBytes: file.size,
        modified: new Date().toISOString().slice(0, 16).replace('T', ' '),
        source: 'local',
        content,
      };
      setFiles((prev) => [item, ...prev.filter((p) => p.name !== file.name)]);
      setActiveFilename(file.name);
      setActiveGcodeContent(content);
      setActiveTab('dashboard');
    };
    reader.readAsText(file);
  }, []);

  const handleCreateCustomGcode = useCallback((filename: string, content: string) => {
    const item: GCodeFileItem = {
      name: filename,
      sizeBytes: new Blob([content]).size,
      modified: new Date().toISOString().slice(0, 16).replace('T', ' '),
      source: 'local',
      content,
    };
    setFiles((prev) => [item, ...prev.filter((p) => p.name !== filename)]);
    setActiveFilename(filename);
    setActiveGcodeContent(content);
    setActiveTab('dashboard');
  }, []);

  const handleRefreshMoonrakerFiles = useCallback(async () => {
    if (!engineRef.current) return;
    try {
      const remote = await engineRef.current.getMoonrakerClient().listGcodeFiles();
      setFiles((prev) => [
        ...remote,
        ...prev.filter((p) => p.source !== 'moonraker'),
      ]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not list Moonraker files';
      setConsoleEntries((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          timestamp: new Date().toTimeString().slice(0, 8),
          direction: 'error',
          text: msg,
        },
      ]);
    }
  }, []);

  const machineStateLabel =
    telemetry.machineState === 'estop'
      ? 'E-Stop Active'
      : telemetry.machineState === 'running'
        ? 'Machining'
        : telemetry.machineState === 'paused'
          ? 'Feedhold Paused'
          : telemetry.machineState === 'offline'
            ? 'Offline'
            : 'Ready';


  return (
    <div className="min-h-screen bg-[#0e1116] text-slate-100 flex flex-col">
      <header className="border-b border-slate-800/90 bg-[#131720] px-5 py-2 flex items-center justify-between gap-8">
        <a
          href="#dashboard"
          onClick={(e) => {
            e.preventDefault();
            setActiveTab('dashboard');
          }}
          className="text-lg font-bold tracking-tight text-slate-100 whitespace-nowrap shrink-0"
        >
          Mainsail CNC
        </a>

        <nav className="flex items-center gap-6 overflow-x-auto">
          {(
            [
              { id: 'dashboard', label: 'Dashboard' },
              { id: 'remote_io', label: 'Remote I/O' },
              { id: 'files', label: 'G-Code Files' },
              { id: 'console', label: 'Console' },
              { id: 'config', label: 'Machine Config' },
            ] as Array<{ id: ActiveTab; label: string }>
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`py-2 text-base font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === tab.id
                  ? 'border-sky-500 text-white'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </nav>

        <div className="shrink-0 flex items-center gap-3">
          <button
            type="button"
            onClick={() => setActiveTab('config')}
            title={
              telemetry.connectionMode === 'emulator'
                ? 'Running on the in-browser emulator, not the real machine. Tap to change.'
                : `Moonraker: ${telemetry.connectionStatus}. Tap to change.`
            }
            className={`h-10 px-3 rounded-md border text-xs font-bold tracking-widest whitespace-nowrap ${
              telemetry.connectionMode === 'emulator'
                ? 'border-amber-500/50 bg-amber-500/10 text-amber-300'
                : telemetry.connectionStatus === 'connected'
                  ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-300'
                  : 'border-rose-500/50 bg-rose-500/10 text-rose-300'
            }`}
          >
            {telemetry.connectionMode === 'emulator'
              ? 'EMULATOR'
              : telemetry.connectionStatus === 'connected'
                ? 'LIVE'
                : 'OFFLINE'}
          </button>
          <span
            className={`px-4 h-12 inline-flex items-center gap-2 rounded-lg text-base font-bold uppercase tracking-wide ${
              telemetry.machineState === 'estop'
                ? 'bg-rose-600 text-white'
                : telemetry.machineState === 'running'
                  ? 'bg-emerald-600 text-white'
                  : telemetry.machineState === 'paused'
                    ? 'bg-amber-500 text-slate-950'
                    : 'bg-sky-600/20 text-sky-300 border border-sky-500/40'
            }`}
          >
            <span className="w-2.5 h-2.5 rounded-full bg-current" />
            {machineStateLabel}
          </span>
          {telemetry.machineState === 'estop' ? (
            <button
              type="button"
              onClick={() => engineRef.current?.firmwareRestart()}
              className="h-14 px-6 text-base font-bold uppercase tracking-wide text-white bg-amber-600 hover:bg-amber-500 rounded-xl flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-5 h-5" />
              Firmware Restart
            </button>
          ) : (
            <button
              type="button"
              onClick={() => engineRef.current?.emergencyStop()}
              className="h-14 px-6 text-lg font-extrabold uppercase tracking-wide text-white bg-red-600 hover:bg-red-500 rounded-xl ring-4 ring-red-600/30 shadow-lg shadow-red-900/40 flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
            >
              <OctagonAlert className="w-6 h-6" />
              E-Stop
            </button>
          )}
        </div>
      </header>

      <main className="flex-1 p-3 w-full">
        {activeTab === 'dashboard' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            <div className="lg:col-span-8 h-[520px] lg:h-[calc(100vh-96px)] min-h-[500px]">
              <CncViewport3D
                ref={viewportRef}
                telemetry={telemetry}
                config={config}
                parsedGCode={parsedGCode}
                liveTraceCount={liveTraceCount}
                onClearTrace={() => engineRef.current?.clearLiveTrace()}
              />
            </div>

            <div className="lg:col-span-4 flex flex-col gap-3 lg:h-[calc(100vh-96px)] min-h-0">
              <DroPanel
                telemetry={telemetry}
                spindleMaxRpm={config.spindleMaxRpm}
                onZeroAxis={(ax) => engineRef.current?.zeroWorkAxis(ax)}
                onSelectWcs={(wcs: WcsName) => engineRef.current?.setActiveWcs(wcs)}
                onSetSpindle={(rpm) => engineRef.current?.setSpindle(rpm)}
              />

              <div className="grid grid-cols-4 gap-1 bg-[#0e1117] border border-slate-800 rounded-xl p-1">
                {([
                  ['jog', 'Jog'],
                  ['head', 'Head'],
                  ['job', 'Program'],
                  ['console', 'Console'],
                ] as const).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setRailTab(id)}
                    className={`h-12 rounded-lg text-base font-semibold transition-colors ${
                      railTab === id ? 'bg-sky-600 text-white' : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="flex-1 min-h-0 overflow-y-auto">
                {railTab === 'jog' && (
                  <JogPanel
                    telemetry={telemetry}
                    onJog={(axis, delta) => engineRef.current?.jogAxis(axis, delta)}
                    onHome={(axes) => engineRef.current?.homeAxes(axes)}
                    onProbeZ={() => engineRef.current?.probeZ()}
                    onGoToWorkZero={() => engineRef.current?.goToWorkZero()}
                  />
                )}
                {railTab === 'head' && (
                  <ScmHeadPanel
                    activeTool={telemetry.activeTool}
                    onSelectTool={(tool) => engineRef.current?.selectHeadTool(tool)}
                  />
                )}
                {railTab === 'job' && (
                  <div className="flex flex-col gap-3">
                    <div className="flex items-center gap-2">
                      <label
                        className="text-sm text-slate-400 whitespace-nowrap"
                        htmlFor="quick-job-select"
                      >
                        Program
                      </label>
                      <select
                        id="quick-job-select"
                        value={activeFilename ?? ''}
                        onChange={(e) => {
                          const found = files.find((f) => f.name === e.target.value);
                          if (found) handleSelectFile(found, false);
                        }}
                        className="flex-1 min-w-0 bg-[#151922] border border-slate-700 rounded-lg h-12 px-3 text-sm font-mono text-slate-200 focus:outline-none focus:border-sky-500"
                      >
                        {files.map((f) => (
                          <option key={`${f.source}-${f.name}`} value={f.name}>
                            {f.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <JobControlPanel
                      telemetry={telemetry}
                      filename={activeFilename}
                      parsedGCode={parsedGCode}
                      spindleMaxRpm={config.spindleMaxRpm}
                      onStartJob={handleStartJob}
                      onPauseResume={() => engineRef.current?.pauseOrResumeJob()}
                      onStopJob={() => engineRef.current?.stopJob()}
                      onFeedOverride={(pct) => engineRef.current?.setFeedrateOverride(pct)}
                      onSetSpindle={(rpm) => engineRef.current?.setSpindle(rpm)}
                      onUploadClick={() => setActiveTab('files')}
                    />
                  </div>
                )}
                {railTab === 'console' && (
                  <ConsolePanel
                    entries={consoleEntries}
                    onSendCommand={(cmd) => engineRef.current?.sendMdiCommand(cmd)}
                    onClearConsole={() => setConsoleEntries([])}
                    compact
                  />
                )}
              </div>
            </div>
          </div>
        )}

        {activeTab === 'remote_io' && (
          <RemoteIoPanel
            snapshot={remoteIo}
            webSerialSupported={
              engineRef.current?.getRemoteIoClient().isWebSerialSupported() ??
              (typeof navigator !== 'undefined' && 'serial' in navigator)
            }
            onConnectWebSerial={(baud) => {
              engineRef.current
                ?.getRemoteIoClient()
                .connectWebSerial(baud)
                .catch((err) => {
                  const msg = err instanceof Error ? err.message : 'Web Serial connection failed';
                  setConsoleEntries((prev) => [
                    ...prev.slice(-199),
                    {
                      id: `serial-err-${Date.now()}`,
                      timestamp: new Date().toTimeString().slice(0, 8),
                      direction: 'error',
                      text: `Remote I/O Serial: ${msg}`,
                    },
                  ]);
                });
            }}
            onDisconnectWebSerial={() => {
              engineRef.current?.getRemoteIoClient().disconnectWebSerial();
            }}
            onToggleOutput={(ch, nextOn) => {
              engineRef.current?.getRemoteIoClient().setChannel(ch, nextOn);
            }}
            onToggleBenchInput={(ch) => {
              engineRef.current?.getRemoteIoClient().toggleBenchInput(ch);
            }}
            onAllOff={() => {
              engineRef.current?.getRemoteIoClient().allOutputsOff();
            }}
            onDownloadCfg={() => {
              const cfgText = engineRef.current?.getRemoteIoClient().renderRemoteIoCfg();
              if (!cfgText) return;
              const blob = new Blob([cfgText], { type: 'text/plain;charset=utf-8' });
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = 'scm_tech99l_remote_io.cfg';
              a.click();
              URL.revokeObjectURL(url);
            }}
          />
        )}

        {activeTab === 'files' && (
          <FilesView
            files={files}
            activeFilename={activeFilename}
            isMoonrakerConnected={
              telemetry.connectionMode === 'moonraker' &&
              telemetry.connectionStatus === 'connected'
            }
            onSelectFile={handleSelectFile}
            onUploadLocalFile={handleUploadLocalFile}
            onCreateCustomGcode={handleCreateCustomGcode}
            onRefreshMoonraker={handleRefreshMoonrakerFiles}
          />
        )}

        {activeTab === 'console' && (
          <div className="max-w-5xl mx-auto">
            <ConsolePanel
              entries={consoleEntries}
              onSendCommand={(cmd) => engineRef.current?.sendMdiCommand(cmd)}
              onClearConsole={() => setConsoleEntries([])}
              compact={false}
            />
          </div>
        )}

        {activeTab === 'config' && (
          <MachineConfigView
            config={config}
            telemetry={telemetry}
            onSaveConfig={handleSaveConfig}
            onSwitchMode={(mode) => engineRef.current?.setConnectionMode(mode)}
            onConnectMoonraker={(url) => engineRef.current?.connectMoonraker(url)}
          />
        )}
      </main>
    </div>
  );
}
