import { RemoteIoGroup, RemoteIoRule, RemoteIoSnapshot } from '../types/cnc';

export const NUM_CH = 48;
export const NUM_GROUPS = 8;
export const NUM_RULES = 8;
const NAME_LEN = 16;

export const T_STATUS = 1;
export const T_SET = 2;
export const T_ACK = 3;
export const T_HEART = 4;
export const T_DIAG = 5;
export const T_CFG_GET = 6;
export const T_CFG = 7;
export const T_CFG_SET = 8;
export const T_PINS = 9;
export const T_GROUP = 10;
export const T_GROUP_SET = 11;
export const T_NAME = 12;
export const T_NAME_SET = 13;
export const T_CFG_END = 14;
export const T_RULE = 15;
export const T_RULE_SET = 16;

export const PIN_MAP: number[] = [
  1, 2, 4, 5, 6, 7, 10, 11,
  12, 13, 14, 15, 16, 17, 18, 21,
  38, 39, 40, 41, 42, 47,
  0, 3, 45, 46,
  255, 255, 255, 255, 255, 255,
  254, 254, 254, 254, 254, 254, 254, 254,
  254, 254, 254, 254, 254, 254, 254, 254,
];

const ACK_MESSAGES: Record<number, string> = {
  0: 'ok',
  1: 'bad request',
  2: 'forbidden (exclusive group conflict)',
  3: 'target offline / I2C expander fault',
  4: 'interlock rule blocked (missing sensor or required output)',
};

// Minimal Web Serial type declarations (no dependency on external @types/w3c-web-serial)
interface WebSerialPort {
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
  open: (options: { baudRate: number }) => Promise<void>;
  close: () => Promise<void>;
  setSignals?: (signals: { dataTerminalReady?: boolean; requestToSend?: boolean }) => Promise<void>;
}

interface NavigatorWithSerial extends Navigator {
  serial?: {
    requestPort: () => Promise<WebSerialPort>;
  };
}

export function crc16Ccitt(data: Uint8Array): number {
  let crc = 0xffff;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i] << 8;
    for (let b = 0; b < 8; b++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

export function cobsEncode(data: Uint8Array): Uint8Array {
  const out: number[] = [0];
  let ci = 0;
  let code = 1;
  for (let i = 0; i < data.length; i++) {
    const b = data[i];
    if (b === 0) {
      out[ci] = code;
      ci = out.length;
      out.push(0);
      code = 1;
    } else {
      out.push(b);
      code++;
      if (code === 0xff) {
        out[ci] = code;
        ci = out.length;
        out.push(0);
        code = 1;
      }
    }
  }
  out[ci] = code;
  return new Uint8Array(out);
}

export function cobsDecode(data: Uint8Array): Uint8Array | null {
  const out: number[] = [];
  let i = 0;
  while (i < data.length) {
    const code = data[i];
    if (code === 0 || i + code > data.length) return null;
    for (let j = 1; j < code; j++) {
      out.push(data[i + j]);
    }
    i += code;
    if (code !== 0xff && i < data.length) {
      out.push(0);
    }
  }
  return new Uint8Array(out);
}

function makeFrame(type: number, seq: number, payload: Uint8Array): Uint8Array {
  const body = new Uint8Array(3 + payload.length + 2);
  body[0] = type & 0xff;
  body[1] = seq & 0xff;
  body[2] = (seq >> 8) & 0xff;
  body.set(payload, 3);
  const crc = crc16Ccitt(body.subarray(0, 3 + payload.length));
  body[3 + payload.length] = crc & 0xff;
  body[4 + payload.length] = (crc >> 8) & 0xff;
  const enc = cobsEncode(body);
  const frame = new Uint8Array(enc.length + 1);
  frame.set(enc, 0);
  frame[enc.length] = 0x00;
  return frame;
}

function readU64LE(buf: Uint8Array, offset: number): bigint {
  let val = 0n;
  for (let i = 7; i >= 0; i--) {
    val = (val << 8n) | BigInt(buf[offset + i]);
  }
  return val;
}

function writeU64LE(buf: Uint8Array, offset: number, val: bigint): void {
  let v = val;
  for (let i = 0; i < 8; i++) {
    buf[offset + i] = Number(v & 0xffn);
    v >>= 8n;
  }
}

function decodeName(buf: Uint8Array, offset: number): string {
  let end = offset;
  while (end < offset + NAME_LEN && buf[end] !== 0) end++;
  return new TextDecoder().decode(buf.subarray(offset, end));
}

function popcount64(v: bigint): number {
  let count = 0;
  let x = v;
  while (x > 0n) {
    count += Number(x & 1n);
    x >>= 1n;
  }
  return count;
}

export function createScmDefaultSnapshot(): RemoteIoSnapshot {
  const names = Array<string>(NUM_CH).fill('');
  // ch 0..13: 14 Top Drills (DRILL_1..DRILL_14)
  for (let i = 0; i < 14; i++) names[i] = `DRILL_${i + 1}`;
  // ch 14..19: 6 Side Drills (HDRILL_1..HDRILL_6)
  for (let i = 0; i < 6; i++) names[14 + i] = `HDRILL_${i + 1}`;
  // ch 20..21: Boring motor & Dust hood
  names[20] = 'BORING_MOTOR';
  names[21] = 'DUST_HOOD';
  // ch 22..25: Strapping inputs
  names[22] = 'SPINDLE_AT_REST';
  names[23] = 'SAW_RETRACTED';
  names[24] = 'SAW_EXTENDED';
  names[25] = 'AIR_PRESS_OK';
  // ch 32..39: PCF8574 OUT bank (0x20)
  names[32] = 'SAW_EXTEND';
  names[33] = 'SAW_RETRACT';
  names[34] = 'AIR_COOL';
  names[35] = 'TOOL_CHANGE';
  names[36] = 'CYL_A';
  names[37] = 'CYL_B';
  // ch 40..47: PCF8574 IN bank (0x21)
  names[40] = 'TOOL_CLAMPED';
  names[41] = 'VACUUM_OK';

  // Outputs: ch 0..21 + ch 32..39
  let dirMask = 0n;
  for (let ch = 0; ch <= 21; ch++) dirMask |= 1n << BigInt(ch);
  for (let ch = 32; ch <= 39; ch++) dirMask |= 1n << BigInt(ch);

  const pcfOutMask = 0xffn << 32n;
  const activeMask = ((1n << 26n) - 1n) | (0xffffn << 32n);

  // Exclusive groups
  let topDrillsMask = 0n;
  for (let ch = 0; ch < 14; ch++) topDrillsMask |= 1n << BigInt(ch);
  let sideDrillsMask = 0n;
  for (let ch = 14; ch < 20; ch++) sideDrillsMask |= 1n << BigInt(ch);
  const sawCylMask = (1n << 32n) | (1n << 33n);

  const groups: RemoteIoGroup[] = [
    { name: 'DRILL_TOP', mask: topDrillsMask },
    { name: 'DRILL_SIDE', mask: sideDrillsMask },
    { name: 'SAW_CYL', mask: sawCylMask },
    { name: '', mask: 0n },
    { name: '', mask: 0n },
    { name: '', mask: 0n },
    { name: '', mask: 0n },
    { name: '', mask: 0n },
  ];

  // Interlock rules: Drills & Saw Extend gated on SPINDLE_AT_REST (ch22) + AIR_PRESS_OK (ch25)
  const reqSensors = (1n << 22n) | (1n << 25n);
  const rules: RemoteIoRule[] = [
    { gated: topDrillsMask | sideDrillsMask, reqIn: reqSensors, reqOut: 0n },
    { gated: 1n << 32n, reqIn: reqSensors, reqOut: 0n },
    { gated: 0n, reqIn: 0n, reqOut: 0n },
    { gated: 0n, reqIn: 0n, reqOut: 0n },
    { gated: 0n, reqIn: 0n, reqOut: 0n },
    { gated: 0n, reqIn: 0n, reqOut: 0n },
    { gated: 0n, reqIn: 0n, reqOut: 0n },
    { gated: 0n, reqIn: 0n, reqOut: 0n },
  ];

  // Safe sensors active on boot in bench mode
  const inputsMask = (1n << 22n) | (1n << 23n) | (1n << 25n) | (1n << 40n) | (1n << 41n);

  return {
    transport: 'bench',
    connected: true,
    baudRate: 115200,
    statusText: 'Bench ESP32-S3 Remote I/O Emulator active',
    inputsMask,
    outputsMask: 0n,
    dirMask,
    safeMask: 0n,
    invMask: pcfOutMask,
    activeMask,
    flags: 0x62, // native active + pcfOutOk + pcfInOk
    bootCount: 1,
    rxOk: 0,
    rxBad: 0,
    names,
    groups,
    rules,
    lastAckMessage: 'ok',
  };
}

export class RemoteIoClient {
  private snapshot: RemoteIoSnapshot;
  private onUpdate: (snap: RemoteIoSnapshot) => void;

  private port: WebSerialPort | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private heartbeatTimer: number | null = null;
  private seq = 0;

  // Staging for CFG_GET dump
  private stageDir = 0n;
  private stageSafe = 0n;
  private stageInv = 0n;
  private stageNames: string[] = [];
  private stageGroups: RemoteIoGroup[] = [];
  private stageRules: RemoteIoRule[] = [];
  private stageActive = 0n;
  private staging = false;

  constructor(onUpdate: (snap: RemoteIoSnapshot) => void) {
    this.onUpdate = onUpdate;
    this.snapshot = createScmDefaultSnapshot();
  }

  public getSnapshot(): RemoteIoSnapshot {
    return {
      ...this.snapshot,
      names: [...this.snapshot.names],
      groups: this.snapshot.groups.map((g) => ({ ...g })),
      rules: this.snapshot.rules.map((r) => ({ ...r })),
    };
  }

  public isWebSerialSupported(): boolean {
    return typeof navigator !== 'undefined' && Boolean((navigator as NavigatorWithSerial).serial);
  }

  public async connectWebSerial(baudRate = 115200): Promise<void> {
    const nav = navigator as NavigatorWithSerial;
    if (!nav.serial) {
      throw new Error('Web Serial API is not supported in this browser (use Chromium / Chrome / Edge)');
    }
    await this.disconnectWebSerial();

    const port = await nav.serial.requestPort();
    await port.open({ baudRate });
    try {
      // Keep DTR/RTS false just like remote_io_gui_v3.py to avoid auto-resetting ESP32-S3
      await port.setSignals?.({ dataTerminalReady: false, requestToSend: false });
    } catch {
      // Ignore if adapter lacks signal lines
    }

    this.port = port;
    this.writer = port.writable ? port.writable.getWriter() : null;
    this.snapshot.transport = 'webserial';
    this.snapshot.connected = true;
    this.snapshot.baudRate = baudRate;
    this.snapshot.statusText = `Web Serial connected (${baudRate} baud RS-422/USB)`;
    this.snapshot.rxOk = 0;
    this.snapshot.rxBad = 0;
    this.emit();

    this.startReadLoop(port);

    // 100ms HEART loop for the 500ms ESP32 watchdog
    this.heartbeatTimer = window.setInterval(() => {
      this.sendRawFrame(T_HEART, new Uint8Array(0));
    }, 100);

    window.setTimeout(() => {
      this.sendRawFrame(T_CFG_GET, new Uint8Array(0));
    }, 250);
  }

  public async disconnectWebSerial(): Promise<void> {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.reader) {
      try {
        await this.reader.cancel();
      } catch {
        // ignore
      }
      this.reader = null;
    }
    if (this.writer) {
      try {
        this.writer.releaseLock();
      } catch {
        // ignore
      }
      this.writer = null;
    }
    if (this.port) {
      try {
        await this.port.close();
      } catch {
        // ignore
      }
      this.port = null;
    }
    if (this.snapshot.transport === 'webserial') {
      this.snapshot = createScmDefaultSnapshot();
      this.emit();
    }
  }

  public setChannel(ch: number, on: boolean): void {
    if (ch < 0 || ch >= NUM_CH) return;
    const bit = 1n << BigInt(ch);
    let mask = bit;
    const value = on ? bit : 0n;

    // Exclusive group atomic switch (matches remote_io_gui_v3.py)
    if (on) {
      for (const g of this.snapshot.groups) {
        if ((g.mask & bit) !== 0n) {
          mask |= g.mask;
        }
      }
    }
    this.sendSetMask(mask, value);
  }

  public setChannelByName(name: string, on: boolean): void {
    const idx = this.snapshot.names.indexOf(name);
    if (idx >= 0) this.setChannel(idx, on);
  }

  public applyToolOutputs(toolCode: number, spindleSpinning: boolean): void {
    // Retract all 14 top drills (ch 0..13), 6 side drills (ch 14..19), boring motor (ch 20), saw extend (ch 32)
    let clearMask = (1n << 20n) | (1n << 32n);
    for (let ch = 0; ch < 20; ch++) clearMask |= 1n << BigInt(ch);

    let setValue = 0n;
    if (!spindleSpinning && toolCode >= 1 && toolCode <= 14) {
      setValue = (1n << BigInt(toolCode - 1)) | (1n << 20n);
    } else if (!spindleSpinning && toolCode >= 21 && toolCode <= 26) {
      setValue = (1n << BigInt(14 + (toolCode - 21))) | (1n << 20n);
    } else if (!spindleSpinning && (toolCode === 30 || toolCode === 90)) {
      setValue = (1n << 32n) | (1n << 20n);
    } else {
      // Main spindle active or idle -> retract saw (ch 33)
      clearMask |= 1n << 33n;
      setValue = 1n << 33n;
    }

    // Update bench sensor feedback for spindle-at-rest & saw endstops
    if (this.snapshot.transport === 'bench') {
      if (spindleSpinning && toolCode === 0) {
        this.snapshot.inputsMask &= ~(1n << 22n); // SPINDLE_AT_REST drops while routing
      } else {
        this.snapshot.inputsMask |= 1n << 22n;
      }
      if (toolCode === 30) {
        this.snapshot.inputsMask &= ~(1n << 23n);
        this.snapshot.inputsMask |= 1n << 24n;
      } else {
        this.snapshot.inputsMask |= 1n << 23n;
        this.snapshot.inputsMask &= ~(1n << 24n);
      }
    }

    this.sendSetMask(clearMask, setValue);
  }

  public allOutputsOff(): void {
    this.sendSetMask(this.snapshot.dirMask, 0n);
  }

  public toggleBenchInput(ch: number): void {
    if (this.snapshot.transport !== 'bench') return;
    const bit = 1n << BigInt(ch);
    this.snapshot.inputsMask ^= bit;
    this.checkBenchRules();
    this.emit();
  }

  public sendSetMask(mask: bigint, value: bigint): void {
    if (this.snapshot.transport === 'webserial') {
      const pl = new Uint8Array(16);
      writeU64LE(pl, 0, mask);
      writeU64LE(pl, 8, value);
      this.sendRawFrame(T_SET, pl);
      return;
    }

    // Bench mode: enforce exact ESP32 firmware checks (dir, groups, interlock rules)
    if ((mask & ~this.snapshot.dirMask) !== 0n) {
      this.snapshot.lastAckMessage = ACK_MESSAGES[1];
      this.emit();
      return;
    }

    const next = (this.snapshot.outputsMask & ~mask) | (value & mask);

    for (const g of this.snapshot.groups) {
      if (g.mask !== 0n && popcount64(next & g.mask) > 1) {
        this.snapshot.lastAckMessage = ACK_MESSAGES[2];
        this.emit();
        return;
      }
    }

    if (!this.rulesOk(next, this.snapshot.inputsMask)) {
      this.snapshot.lastAckMessage = ACK_MESSAGES[4];
      this.emit();
      return;
    }

    this.snapshot.outputsMask = next;
    this.snapshot.flags &= ~0x05; // clear forcedSafe & ruleTrip
    this.snapshot.rxOk += 1;
    this.snapshot.lastAckMessage = ACK_MESSAGES[0];
    this.emit();
  }

  private rulesOk(out: bigint, inp: bigint): boolean {
    for (const r of this.snapshot.rules) {
      if (r.gated === 0n || (out & r.gated) === 0n) continue;
      if ((inp & r.reqIn) !== r.reqIn) return false;
      if ((out & r.reqOut) !== r.reqOut) return false;
    }
    return true;
  }

  private checkBenchRules(): void {
    if (!this.rulesOk(this.snapshot.outputsMask, this.snapshot.inputsMask)) {
      this.snapshot.outputsMask = this.snapshot.safeMask & this.snapshot.dirMask;
      this.snapshot.flags |= 0x05; // forcedSafe + ruleTrip
      this.snapshot.lastAckMessage = 'INTERLOCK TRIPPED: outputs forced to safe state';
    }
  }

  private async sendRawFrame(type: number, payload: Uint8Array): Promise<void> {
    if (!this.writer) return;
    this.seq = (this.seq + 1) & 0xffff;
    const frame = makeFrame(type, this.seq, payload);
    try {
      await this.writer.write(frame);
    } catch {
      // handled on read close
    }
  }

  private async startReadLoop(port: WebSerialPort): Promise<void> {
    if (!port.readable) return;
    const reader = port.readable.getReader();
    this.reader = reader;
    const buf: number[] = [];
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value) continue;
        for (let i = 0; i < value.length; i++) {
          const b = value[i];
          if (b === 0) {
            if (buf.length > 0) {
              this.handleRxFrame(new Uint8Array(buf));
              buf.length = 0;
            }
          } else if (buf.length < 200) {
            buf.push(b);
          } else {
            buf.length = 0;
          }
        }
      }
    } catch {
      // port disconnected
    } finally {
      reader.releaseLock();
    }
  }

  private handleRxFrame(raw: Uint8Array): void {
    const body = cobsDecode(raw);
    if (!body || body.length < 5) {
      this.snapshot.rxBad++;
      return;
    }
    const rxCrc = body[body.length - 2] | (body[body.length - 1] << 8);
    if (crc16Ccitt(body.subarray(0, body.length - 2)) !== rxCrc) {
      this.snapshot.rxBad++;
      return;
    }

    this.snapshot.rxOk++;
    const type = body[0];
    const pl = body.subarray(3, body.length - 2);

    if (type === T_STATUS && pl.length === 18) {
      this.snapshot.inputsMask = readU64LE(pl, 0);
      this.snapshot.outputsMask = readU64LE(pl, 8);
      this.snapshot.flags = pl[16];
      this.snapshot.bootCount = pl[17];
      this.emit();
    } else if (type === T_ACK && pl.length === 3) {
      const res = pl[2];
      this.snapshot.lastAckMessage = ACK_MESSAGES[res] ?? `result ${res}`;
      this.emit();
    } else if (type === T_CFG && pl.length === 28) {
      this.stageDir = readU64LE(pl, 0);
      this.stageSafe = readU64LE(pl, 8);
      this.stageInv = readU64LE(pl, 16);
      this.stageNames = Array<string>(NUM_CH).fill('');
      this.stageGroups = Array.from({ length: NUM_GROUPS }, () => ({ name: '', mask: 0n }));
      this.stageRules = Array.from({ length: NUM_RULES }, () => ({
        gated: 0n,
        reqIn: 0n,
        reqOut: 0n,
      }));
      this.staging = true;
    } else if (type === T_PINS && pl.length === 72 && this.staging) {
      this.stageActive = readU64LE(pl, 48);
    } else if (type === T_GROUP && pl.length === 9 + NAME_LEN && this.staging && pl[0] < NUM_GROUPS) {
      this.stageGroups[pl[0]] = {
        mask: readU64LE(pl, 1),
        name: decodeName(pl, 9),
      };
    } else if (type === T_RULE && pl.length === 25 && this.staging && pl[0] < NUM_RULES) {
      this.stageRules[pl[0]] = {
        gated: readU64LE(pl, 1),
        reqIn: readU64LE(pl, 9),
        reqOut: readU64LE(pl, 17),
      };
    } else if (type === T_NAME && pl.length === 1 + NAME_LEN && this.staging && pl[0] < NUM_CH) {
      this.stageNames[pl[0]] = decodeName(pl, 1);
    } else if (type === T_CFG_END && this.staging) {
      this.snapshot.dirMask = this.stageDir;
      this.snapshot.safeMask = this.stageSafe;
      this.snapshot.invMask = this.stageInv;
      this.snapshot.activeMask = this.stageActive;
      this.snapshot.names = this.stageNames;
      this.snapshot.groups = this.stageGroups;
      this.snapshot.rules = this.stageRules;
      this.staging = false;
      this.emit();
    }
  }

  public renderRemoteIoCfg(): string {
    const s = this.snapshot;
    const lines: string[] = [
      '# SCM Tech 99L Remote I/O v2 configuration (ESP32-S3 + 2x PCF8574T)',
      '# Compatible with remote_io_gui_v3.py and remote_io_esp32.ino',
      '',
      '[board]',
      'addr_out: 0x20',
      'addr_in: 0x21',
      'diag_ms: 1000',
    ];

    const bitsText = (mask: bigint): string => {
      const items: string[] = [];
      for (let ch = 0; ch < NUM_CH; ch++) {
        if ((mask >> BigInt(ch)) & 1n) {
          items.push(s.names[ch] || String(ch));
        }
      }
      return items.join(',');
    };

    for (let ch = 0; ch < NUM_CH; ch++) {
      const bit = 1n << BigInt(ch);
      const nm = s.names[ch];
      const out = (s.dirMask & bit) !== 0n;
      const inv = (s.invMask & bit) !== 0n;
      const safe = (s.safeMask & bit) !== 0n;
      if (!nm && !out && !inv && !safe) continue;
      lines.push('');
      lines.push(`[channel ${ch}]`);
      if (nm) lines.push(`name: ${nm}`);
      lines.push(`mode: ${out ? 'out' : 'in'}`);
      lines.push(`invert: ${inv ? 'True' : 'False'}`);
      lines.push(`safe: ${safe ? 'True' : 'False'}`);
    }

    s.groups.forEach((g, idx) => {
      if (!g.mask && !g.name) return;
      lines.push('');
      lines.push(`[group ${g.name || idx}]`);
      if (g.mask) lines.push(`channels: ${bitsText(g.mask)}`);
    });

    s.rules.forEach((r, idx) => {
      if (!r.gated) return;
      lines.push('');
      lines.push(`[rule ${idx}]`);
      lines.push(`gated: ${bitsText(r.gated)}`);
      if (r.reqIn) lines.push(`needs_inputs: ${bitsText(r.reqIn)}`);
      if (r.reqOut) lines.push(`needs_outputs: ${bitsText(r.reqOut)}`);
    });

    return lines.join('\n') + '\n';
  }

  private emit(): void {
    this.onUpdate(this.getSnapshot());
  }
}
