#!/usr/bin/env python3
"""Remote I/O tester / commissioning tool, protocol v2 (ESP32-S3 + 2x PCF8574T).

Channels 0..47: native GPIO (direction configurable), 32..39 PCF OUT bank,
40..47 PCF IN bank. Names, groups, interlock rules, direction, polarity and safe
state are stored in the ESP32's NV memory; the ESP32 sends them on connect.

Interlock rules (right side): a rule lists GATED outputs that may only be on while
every "needs input" channel reads active and every "needs output" channel is on.
The ESP32 refuses a SET that breaks a rule (result 4) and, if a rule is broken while
a gated output is on (sensor lost), forces ALL outputs to the safe state. The "State"
column shows each rule live: OPEN = gated outputs allowed, BLOCKED = what is missing.

Configuration files, Klipper style ([section] + "key: value" + '#' comments):
  Save .cfg  - write the table below to a plain text file
  Load .cfg  - read it back into the table (works offline, sends nothing)
  Write config to ESP32 - upload the table to the ESP32 NV memory
Disconnecting (button, unplugged cable, or 3 s of link silence) clears the whole
channel table so you never look at stale GPIO state.

Auto HEART is on by default: the ESP32 watchdog drops outputs to the safe state
after 500 ms without frames. DTR/RTS stay off so opening the port does not
reset the ESP32 on boards with auto-reset.
"""

import os
import queue
import struct
import threading
import time
import tkinter as tk
from tkinter import ttk, messagebox, scrolledtext, filedialog

try:
    import serial
    from serial.tools.list_ports import comports
except ImportError:
    serial = None

(T_STATUS, T_SET, T_ACK, T_HEART, T_DIAG, T_CFG_GET, T_CFG, T_CFG_SET, T_PINS,
 T_GROUP, T_GROUP_SET, T_NAME, T_NAME_SET, T_CFG_END, T_RULE, T_RULE_SET) = range(1, 17)

NUM_CH, NUM_GROUPS, NUM_RULES, NAME_LEN = 48, 8, 8, 16

RESULT = {0: "ok", 1: "bad request",
          2: "forbidden (group exclusivity, or rule conflict with a live output / safe state)",
          3: "target offline / I2C failure",
          4: "interlock rule not satisfied (e.g. sensor A not active)"}

PRESETS = ["SAW_FWD", "SAW_BACK", "SAW_RETRACT", "SAW_EXTEND", "CYL_A", "CYL_B",
           "AIR_COOL", "TOOL_CHANGE", "SAW_RETRACTED", "SAW_EXTENDED"] + \
          ["DRILL_%d" % i for i in range(1, 18)]

LINK_LOST_S = 3.0          # no valid frame for this long -> treat as unplugged


# ---------------------------------------------------------------------
# framing helpers
# ---------------------------------------------------------------------
def crc16(data):
    crc = 0xFFFF
    for b in data:
        crc ^= b << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x1021) & 0xFFFF if crc & 0x8000 else (crc << 1) & 0xFFFF
    return crc


def cobs_encode(data):
    out = bytearray([0]); ci, code = 0, 1
    for b in data:
        if b == 0:
            out[ci] = code; ci = len(out); out.append(0); code = 1
        else:
            out.append(b); code += 1
            if code == 0xFF:
                out[ci] = code; ci = len(out); out.append(0); code = 1
    out[ci] = code
    return bytes(out)


def cobs_decode(data):
    out = bytearray(); i = 0
    while i < len(data):
        code = data[i]
        if code == 0 or i + code > len(data):
            raise ValueError("bad COBS")
        out += data[i + 1:i + code]; i += code
        if code != 0xFF and i < len(data):
            out.append(0)
    return bytes(out)


def make_frame(t, seq, payload=b""):
    body = struct.pack("<BH", t, seq) + payload
    body += struct.pack("<H", crc16(body))
    return cobs_encode(body) + b"\x00"


def pack_name(n):
    return n.encode("ascii").ljust(NAME_LEN, b"\x00")


def unpack_name(b):
    return b.split(b"\x00", 1)[0].decode("ascii", "replace")


def norm_name(text):
    n = text.strip().upper()
    ok = len(n) <= NAME_LEN - 1 and all(
        (c.isalpha() and c.isascii()) or c == "_" or (c.isdigit() and c.isascii() and i > 0)
        for i, c in enumerate(n))
    return n if ok else None


# ---------------------------------------------------------------------
# static board map (same as PIN_MAP[] in the firmware) - used offline so a
# .cfg can be edited / validated without an ESP32 attached
# ---------------------------------------------------------------------
PIN_MAP = ([1, 2, 4, 5, 6, 7, 10, 11, 12, 13, 14, 15, 16, 17, 18, 21,
            38, 39, 40, 41, 42, 47, 0, 3, 45, 46] + [255] * 6 + [254] * 16)
STRAP_CH = set(range(22, 26))          # GPIO0/3/45/46: input only
DEFAULT_BOARD = dict(addr_out=0x20, addr_in=0x21, diag_ms=1000)


def default_pins():
    oc = ic = 0
    for ch, p in enumerate(PIN_MAP):
        bit = 1 << ch
        if p == 255:
            continue
        if p == 254:
            if ch < 40:
                oc |= bit
            else:
                ic |= bit
        else:
            ic |= bit
            if ch not in STRAP_CH:
                oc |= bit
    return dict(pins=list(PIN_MAP), active=oc | ic, out_cap=oc, in_cap=ic)


DEFAULT_PINS = default_pins()


def pin_text(p):
    return "--" if p == 255 else ("PCF8574" if p == 254 else "GPIO%d" % p)


def bits_text(mask, names):
    return ",".join((names[ch] or str(ch)) for ch in range(NUM_CH) if (mask >> ch) & 1)


# ---------------------------------------------------------------------
# config validation (shared by the table and the .cfg reader)
# ---------------------------------------------------------------------
def validate_config(c, pins):
    dr, sf, iv, names = c["dir"], c["safe"], c["inv"], c["names"]
    oc, ic = pins["out_cap"], pins["in_cap"]
    if dr & ~oc:
        raise ValueError("channel(s) %s cannot be outputs (input only / not fitted)"
                         % bits_text(dr & ~oc, names))
    if sf & ~dr:
        raise ValueError("safe state set on an input channel: %s" % bits_text(sf & ~dr, names))
    if iv & ~(oc | ic):
        raise ValueError("invert set on a channel that is not fitted: %s"
                         % bits_text(iv & ~(oc | ic), names))
    seen = {}
    for ch, nm in enumerate(names):
        if not nm:
            continue
        if norm_name(nm) != nm:
            raise ValueError("bad name for ch%d (A-Z 0-9 _, max 15, no leading digit)" % ch)
        if nm in seen:
            raise ValueError("duplicate channel name '%s' (ch%d and ch%d)" % (nm, seen[nm], ch))
        seen[nm] = ch
    gseen = {}
    for g, (m, gn) in enumerate(c["groups"]):
        if gn:
            if norm_name(gn) != gn:
                raise ValueError("bad group name %d" % g)
            if gn in gseen:
                raise ValueError("duplicate group name '%s'" % gn)
            gseen[gn] = g
        if m and not gn:
            raise ValueError("group %d has channels but no name" % g)
        if m & ~dr:
            raise ValueError("group %d: %s is not an output (mode out)"
                             % (g, bits_text(m & ~dr, names)))
        if bin(m & sf).count("1") > 1:
            raise ValueError("group %d: more than one member is on in the safe state" % g)
    for r, (gm, ri, ro) in enumerate(c["rules"]):
        if (ri or ro) and not gm:
            raise ValueError("rule %d has conditions but no gated outputs" % r)
        if gm & ~dr:
            raise ValueError("rule %d: a gated channel is not an output (mode out)" % r)
        if ro & ~dr:
            raise ValueError("rule %d: a needs-output channel is not an output" % r)
        if ri & dr:
            raise ValueError("rule %d: a needs-input channel is set to output" % r)
        if ri & ~ic:
            raise ValueError("rule %d: a needs-input channel is not fitted" % r)
        if gm & ro:
            raise ValueError("rule %d: a channel cannot be gated and needed at once" % r)
        if gm & sf:
            raise ValueError("rule %d: a gated output cannot be on in the safe state" % r)


# ---------------------------------------------------------------------
# Klipper-style .cfg writer
# ---------------------------------------------------------------------
def render_cfg(c, pins, board, origin=""):
    names = c["names"]
    L = []
    a = L.append
    a("# Remote I/O v2 configuration - ESP32-S3 + 2x PCF8574T")
    a("# Klipper-style file: [section] headers, 'key: value' pairs, '#' comments.")
    a("# Generated %s%s" % (time.strftime("%Y-%m-%d %H:%M:%S"), origin))
    a("#")
    a("# ch 0..31 native GPIO, ch 32..39 PCF8574 OUT bank, ch 40..47 PCF8574 IN bank.")
    a("# Channels not listed keep defaults: mode in, no name, invert False, safe False.")
    a("# invert: True = active-low output / NC input.  safe: True = on in the safe state.")
    a("# Groups: at most one member may be on.  Rules: gated outputs only while all")
    a("# needs_inputs read active and all needs_outputs are on.")
    a("# Load this file, then press 'Write config to ESP32' to store it in NV flash.")
    a("")
    a("[board]")
    a("addr_out: 0x%02X          # PCF8574 OUT bank, 0x00 = not fitted" % board["addr_out"])
    a("addr_in: 0x%02X           # PCF8574 IN  bank, 0x00 = not fitted" % board["addr_in"])
    a("diag_ms: %d              # DIAG period, 0 = off" % board["diag_ms"])
    for ch in range(NUM_CH):
        nm = names[ch]
        out = bool((c["dir"] >> ch) & 1)
        inv = bool((c["inv"] >> ch) & 1)
        safe = bool((c["safe"] >> ch) & 1)
        if not (nm or out or inv or safe):
            continue
        a("")
        a("[channel %d]" % ch)
        a("# pin: %s" % pin_text(pins["pins"][ch]))
        if nm:
            a("name: %s" % nm)
        a("mode: %s" % ("out" if out else "in"))
        a("invert: %s" % ("True" if inv else "False"))
        a("safe: %s" % ("True" if safe else "False"))
    for g, (m, gn) in enumerate(c["groups"]):
        if not (m or gn):
            continue
        a("")
        a("[group %s]" % (gn or str(g)))
        a("# exclusive: at most one of these outputs may be on")
        if m:
            a("channels: %s" % bits_text(m, names))
    for r, (gm, ri, ro) in enumerate(c["rules"]):
        if not gm:
            continue
        a("")
        a("[rule %d]" % r)
        a("gated: %s" % bits_text(gm, names))
        if ri:
            a("needs_inputs: %s" % bits_text(ri, names))
        if ro:
            a("needs_outputs: %s" % bits_text(ro, names))
    return "\n".join(L) + "\n"


# ---------------------------------------------------------------------
# Klipper-style .cfg reader
# ---------------------------------------------------------------------
def cfg_bool(v, ln):
    s = v.strip().lower()
    if s in ("1", "true", "yes", "on"):
        return True
    if s in ("0", "false", "no", "off"):
        return False
    raise ValueError("line %d: expected True/False, got '%s'" % (ln, v))


def cfg_int(v, ln):
    try:
        return int(v.strip(), 0)
    except ValueError:
        raise ValueError("line %d: bad number '%s'" % (ln, v))


def parse_cfg(text):
    """Returns dict(board, dir, safe, inv, names, groups, rules). Raises ValueError."""
    sections, cur, lastkey = [], None, None
    for ln, raw in enumerate(text.splitlines(), 1):
        line = raw.split("#", 1)[0].split(";", 1)[0].rstrip()
        if not line.strip():
            continue
        s = line.strip()
        if s.startswith("["):
            if not s.endswith("]"):
                raise ValueError("line %d: unterminated section header" % ln)
            parts = s[1:-1].strip().split(None, 1)
            if not parts:
                raise ValueError("line %d: empty section header" % ln)
            cur = [parts[0].lower(), parts[1].strip() if len(parts) > 1 else "", {}, ln]
            sections.append(cur)
            lastkey = None
            continue
        if cur is None:
            raise ValueError("line %d: '%s' outside of a section" % (ln, s))
        if ":" in s:
            k, v = s.split(":", 1)
        elif "=" in s:
            k, v = s.split("=", 1)
        elif lastkey:                       # indented continuation of a list
            cur[2][lastkey] = (cur[2][lastkey] + " " + s).strip()
            continue
        else:
            raise ValueError("line %d: expected 'key: value'" % ln)
        k = k.strip().lower()
        if not k:
            raise ValueError("line %d: empty key" % ln)
        if k in cur[2]:
            raise ValueError("line %d: duplicate key '%s'" % (ln, k))
        cur[2][k] = v.strip()
        lastkey = k

    board = dict(DEFAULT_BOARD)
    chans, gsecs, rsecs, ridx = {}, [], [], set()
    for kind, arg, kv, ln in sections:
        if kind in ("board", "remote_io", "remoteio", "mcu"):
            for k, v in kv.items():
                if k in ("addr_out", "addr_in"):
                    a = cfg_int(v, ln)
                    if not (a == 0 or 0x20 <= a <= 0x27 or 0x38 <= a <= 0x3F):
                        raise ValueError("line %d: %s must be 0 or 0x20..0x27 / 0x38..0x3F"
                                         % (ln, k))
                    board[k] = a
                elif k in ("diag_ms", "diag_period_ms"):
                    d = cfg_int(v, ln)
                    if d != 0 and not (100 <= d <= 60000):
                        raise ValueError("line %d: diag_ms must be 0 or 100..60000" % ln)
                    board["diag_ms"] = d
                else:
                    raise ValueError("line %d: unknown key '%s' in [%s]" % (ln, k, kind))
        elif kind in ("channel", "ch", "io", "gpio"):
            if not arg.isdigit() or int(arg) >= NUM_CH:
                raise ValueError("line %d: [channel N] needs N in 0..%d" % (ln, NUM_CH - 1))
            ch = int(arg)
            if ch in chans:
                raise ValueError("line %d: [channel %d] defined twice" % (ln, ch))
            d = dict(name="", out=False, inv=False, safe=False)
            for k, v in kv.items():
                if k == "name":
                    nm = norm_name(v)
                    if nm is None:
                        raise ValueError("line %d: bad name '%s' "
                                         "(A-Z 0-9 _, max 15, no leading digit)" % (ln, v))
                    d["name"] = nm
                elif k in ("mode", "dir", "direction"):
                    m = v.strip().lower()
                    if m in ("out", "output"):
                        d["out"] = True
                    elif m in ("in", "input"):
                        d["out"] = False
                    else:
                        raise ValueError("line %d: mode must be 'in' or 'out'" % ln)
                elif k in ("invert", "inv", "inverted", "active_low"):
                    d["inv"] = cfg_bool(v, ln)
                elif k in ("safe", "safe_value", "shutdown_value"):
                    d["safe"] = cfg_bool(v, ln)
                elif k in ("pin", "gpio"):
                    pass                    # informational; channels are addressed by number
                else:
                    raise ValueError("line %d: unknown key '%s' in [channel %d]" % (ln, k, ch))
            chans[ch] = d
        elif kind in ("group", "exclusive_group"):
            gsecs.append((arg, kv, ln))
        elif kind in ("rule", "interlock"):
            if not arg.isdigit() or int(arg) >= NUM_RULES:
                raise ValueError("line %d: [rule N] needs N in 0..%d" % (ln, NUM_RULES - 1))
            r = int(arg)
            if r in ridx:
                raise ValueError("line %d: [rule %d] defined twice" % (ln, r))
            ridx.add(r)
            rsecs.append((r, kv, ln))
        else:
            raise ValueError("line %d: unknown section [%s]" % (ln, kind))

    if board["addr_out"] and board["addr_out"] == board["addr_in"]:
        raise ValueError("addr_out and addr_in must differ")

    names, nmap = [""] * NUM_CH, {}
    for ch in sorted(chans):
        nm = chans[ch]["name"]
        names[ch] = nm
        if nm:
            if nm in nmap:
                raise ValueError("duplicate channel name '%s' (ch%d and ch%d)"
                                 % (nm, nmap[nm], ch))
            nmap[nm] = ch

    def mask(text, where):
        m = 0
        for tok in text.replace(",", " ").split():
            t = tok.upper()
            if t.isdigit():
                if int(t) >= NUM_CH:
                    raise ValueError("%s: channel %s out of range" % (where, t))
                ch = int(t)
            elif t in nmap:
                ch = nmap[t]
            else:
                raise ValueError("%s: unknown channel '%s' "
                                 "(define it in a [channel N] section)" % (where, tok))
            m |= 1 << ch
        return m

    dr = sf = iv = 0
    for ch, d in chans.items():
        bit = 1 << ch
        if d["out"]:
            dr |= bit
        if d["inv"]:
            iv |= bit
        if d["safe"]:
            sf |= bit

    groups, used = [(0, "")] * NUM_GROUPS, set()
    for arg, kv, ln in gsecs:
        idx, name = None, ""
        if arg.isdigit():
            idx = int(arg)
            if idx >= NUM_GROUPS:
                raise ValueError("line %d: group index must be 0..%d" % (ln, NUM_GROUPS - 1))
        elif arg:
            name = norm_name(arg)
            if name is None:
                raise ValueError("line %d: bad group name '%s'" % (ln, arg))
        else:
            raise ValueError("line %d: [group] needs a name or an index" % ln)
        text = ""
        for k, v in kv.items():
            if k in ("channels", "outputs", "members"):
                text = v
            elif k == "name":
                nm = norm_name(v)
                if nm is None:
                    raise ValueError("line %d: bad group name '%s'" % (ln, v))
                name = nm
            else:
                raise ValueError("line %d: unknown key '%s' in [group %s]" % (ln, k, arg))
        m = mask(text, "line %d ([group %s])" % (ln, arg))
        if idx is None:
            idx = 0
            while idx in used:
                idx += 1
            if idx >= NUM_GROUPS:
                raise ValueError("line %d: more than %d groups" % (ln, NUM_GROUPS))
        if idx in used:
            raise ValueError("line %d: group slot %d used twice" % (ln, idx))
        used.add(idx)
        groups[idx] = (m, name)

    rules = [(0, 0, 0)] * NUM_RULES
    for r, kv, ln in rsecs:
        gt = it = ot = ""
        for k, v in kv.items():
            if k in ("gated", "gated_outputs"):
                gt = v
            elif k in ("needs_inputs", "needs_in", "req_in", "inputs"):
                it = v
            elif k in ("needs_outputs", "needs_out", "req_out", "outputs"):
                ot = v
            else:
                raise ValueError("line %d: unknown key '%s' in [rule %d]" % (ln, k, r))
        where = "line %d ([rule %d])" % (ln, r)
        rules[r] = (mask(gt, where), mask(it, where), mask(ot, where))

    return dict(board=board, dir=dr, safe=sf, inv=iv,
                names=names, groups=groups, rules=rules)


# ---------------------------------------------------------------------
# GUI
# ---------------------------------------------------------------------
class App:
    def __init__(self, root):
        self.root = root
        root.title("Remote I/O v2 - ESP32-S3 + PCF8574")
        root.geometry("1380x960")
        self.q = queue.Queue()
        self.ser = None
        self.stop = None
        self.seq = 0
        self.lock = threading.Lock()
        self.hb_job = None
        self.dev = dict(cfg=None, pins=None, names=[""] * NUM_CH,
                        groups=[(0, "")] * NUM_GROUPS,
                        rules=[(0, 0, 0)] * NUM_RULES, flags=0, boot=0,
                        inputs=0, outputs=0, rev=None)
        self.board = dict(DEFAULT_BOARD)
        self.cfg_path = None
        self._stage = None
        self.dirty = False
        self.writing = False
        self.trip_seen = False
        self.pending = []        # [(type, payload, desc)] sequential writes
        self.inflight = None     # (seq, type, payload, desc, t0, tries)
        self.rx_ok = self.rx_bad = 0
        self.rx_ever = False
        self.last_rx = 0.0
        self.build()
        self.clear_fields()
        self.refresh_ports()
        root.after(30, self.tick)
        root.bind("<Control-s>", lambda e: self.save_file())
        root.bind("<Control-o>", lambda e: self.load_file())
        root.protocol("WM_DELETE_WINDOW", self.close)

    # ---------------- UI ----------------
    def build(self):
        top = ttk.Frame(self.root, padding=6); top.pack(fill=tk.X)
        ttk.Label(top, text="Port").pack(side=tk.LEFT)
        self.port = ttk.Combobox(top, width=28); self.port.pack(side=tk.LEFT, padx=4)
        ttk.Button(top, text="Refresh", command=self.refresh_ports).pack(side=tk.LEFT)
        ttk.Label(top, text="Baud").pack(side=tk.LEFT, padx=(10, 0))
        self.baud = ttk.Combobox(top, width=8,
                                 values=["9600", "57600", "115200", "230400", "460800", "921600"])
        self.baud.set("115200"); self.baud.pack(side=tk.LEFT, padx=4)
        self.btn_conn = ttk.Button(top, text="Connect", command=self.toggle)
        self.btn_conn.pack(side=tk.LEFT, padx=6)
        self.v_heart = tk.BooleanVar(value=True)
        ttk.Checkbutton(top, text="Auto HEART 100 ms", variable=self.v_heart).pack(side=tk.LEFT, padx=6)
        self.v_dtr = tk.BooleanVar(value=False); self.v_rts = tk.BooleanVar(value=False)
        ttk.Checkbutton(top, text="DTR", variable=self.v_dtr).pack(side=tk.LEFT)
        ttk.Checkbutton(top, text="RTS", variable=self.v_rts).pack(side=tk.LEFT)

        main = ttk.Frame(self.root, padding=4); main.pack(fill=tk.BOTH, expand=True)
        main.columnconfigure(0, weight=3); main.columnconfigure(1, weight=2)
        main.rowconfigure(0, weight=1)

        left = ttk.LabelFrame(main, text="Channels (name / mode / invert / safe / command)", padding=4)
        left.grid(row=0, column=0, sticky="nsew")
        cv = tk.Canvas(left, highlightthickness=0); sb = ttk.Scrollbar(left, command=cv.yview)
        cv.configure(yscrollcommand=sb.set)
        sb.pack(side=tk.RIGHT, fill=tk.Y); cv.pack(fill=tk.BOTH, expand=True)
        grid = ttk.Frame(cv); cv.create_window((0, 0), window=grid, anchor="nw")
        grid.bind("<Configure>", lambda e: cv.configure(scrollregion=cv.bbox("all")))
        for c, h in enumerate(["Ch", "Pin", "Name", "Mode", "Inv", "Safe", "Cmd", "In", "Out"]):
            ttk.Label(grid, text=h, font=("TkDefaultFont", 9, "bold")).grid(row=0, column=c, padx=3)
        self.w = {}
        for ch in range(NUM_CH):
            r = ch + 1
            d = {}
            ttk.Label(grid, text=str(ch)).grid(row=r, column=0, padx=3)
            d["pin"] = ttk.Label(grid, text="--", width=8); d["pin"].grid(row=r, column=1)
            d["name_v"] = tk.StringVar()
            d["name"] = ttk.Combobox(grid, textvariable=d["name_v"], width=17, values=PRESETS)
            d["name"].grid(row=r, column=2, padx=2)
            d["name"].bind("<KeyRelease>", lambda e: self.mark_dirty())
            d["name"].bind("<<ComboboxSelected>>", lambda e: self.mark_dirty())
            d["mode_v"] = tk.StringVar(value="in")
            d["mode"] = ttk.Combobox(grid, textvariable=d["mode_v"],
                                     values=["in", "out"], width=4, state="readonly")
            d["mode"].grid(row=r, column=3)
            d["mode"].bind("<<ComboboxSelected>>", lambda e, c=ch: self.mode_changed(c))
            d["inv_v"] = tk.BooleanVar(); d["safe_v"] = tk.BooleanVar(); d["cmd_v"] = tk.BooleanVar()
            d["inv"] = ttk.Checkbutton(grid, variable=d["inv_v"], command=self.mark_dirty)
            d["inv"].grid(row=r, column=4)
            d["safe"] = ttk.Checkbutton(grid, variable=d["safe_v"], command=self.mark_dirty)
            d["safe"].grid(row=r, column=5)
            d["cmd"] = ttk.Checkbutton(grid, variable=d["cmd_v"],
                                       command=lambda c=ch: self.cmd_toggled(c))
            d["cmd"].grid(row=r, column=6)
            d["in_led"] = self.led(grid); d["in_led"].grid(row=r, column=7)
            d["out_led"] = self.led(grid); d["out_led"].grid(row=r, column=8)
            self.w[ch] = d

        right = ttk.Frame(main); right.grid(row=0, column=1, sticky="nsew", padx=(6, 0))
        right.rowconfigure(4, weight=1); right.columnconfigure(0, weight=1)

        gf = ttk.LabelFrame(right, text="Exclusive groups (at most one output on) - "
                                        "channels by number or name", padding=4)
        gf.grid(row=0, column=0, sticky="ew")
        self.g_name, self.g_chans = [], []
        for g in range(NUM_GROUPS):
            ttk.Label(gf, text=str(g)).grid(row=g, column=0)
            n = tk.StringVar(); c = tk.StringVar()
            e1 = ttk.Entry(gf, textvariable=n, width=12); e1.grid(row=g, column=1, padx=2)
            e2 = ttk.Entry(gf, textvariable=c, width=48); e2.grid(row=g, column=2, padx=2, pady=1)
            for e in (e1, e2):
                e.bind("<KeyRelease>", lambda ev: self.mark_dirty())
            self.g_name.append(n); self.g_chans.append(c)

        rf = ttk.LabelFrame(right, text="Interlock rules: GATED outputs only while all NEEDS-IN "
                                        "inputs are active and all NEEDS-OUT outputs are on",
                            padding=4)
        rf.grid(row=1, column=0, sticky="ew", pady=(4, 0))
        for c, h in enumerate(["#", "Gated outputs", "Needs inputs", "Needs outputs", "State"]):
            ttk.Label(rf, text=h, font=("TkDefaultFont", 9, "bold")).grid(row=0, column=c, padx=2)
        self.r_gated, self.r_in, self.r_out, self.r_state = [], [], [], []
        for r in range(NUM_RULES):
            ttk.Label(rf, text=str(r)).grid(row=r + 1, column=0)
            vg, vi, vo = tk.StringVar(), tk.StringVar(), tk.StringVar()
            for col, (v, wd) in enumerate(((vg, 30), (vi, 14), (vo, 14)), start=1):
                e = ttk.Entry(rf, textvariable=v, width=wd)
                e.grid(row=r + 1, column=col, padx=2, pady=1)
                e.bind("<KeyRelease>", lambda ev: self.mark_dirty())
            st = ttk.Label(rf, text="", width=22); st.grid(row=r + 1, column=4, padx=2)
            self.r_gated.append(vg); self.r_in.append(vi)
            self.r_out.append(vo); self.r_state.append(st)

        bf = ttk.Frame(right); bf.grid(row=2, column=0, sticky="ew", pady=(4, 0))
        for t, f in (("Write config to ESP32", self.write_config), ("Reload from ESP32", self.reload),
                     ("All outputs off", self.all_off), ("Safe state", self.safe_state)):
            ttk.Button(bf, text=t, command=f).pack(side=tk.LEFT, padx=2)

        ff = ttk.Frame(right); ff.grid(row=3, column=0, sticky="ew", pady=4)
        ttk.Button(ff, text="Save .cfg", command=self.save_file).pack(side=tk.LEFT, padx=2)
        ttk.Button(ff, text="Load .cfg", command=self.load_file).pack(side=tk.LEFT, padx=2)
        ttk.Button(ff, text="New (empty)", command=self.new_file).pack(side=tk.LEFT, padx=2)
        self.file_lbl = ttk.Label(ff, text="no file", foreground="#666")
        self.file_lbl.pack(side=tk.LEFT, padx=6)

        lf = ttk.LabelFrame(right, text="Monitor", padding=2)
        lf.grid(row=4, column=0, sticky="nsew")
        self.log = scrolledtext.ScrolledText(lf, height=14, font=("Courier", 9), bg="#111", fg="#ddd")
        self.log.pack(fill=tk.BOTH, expand=True)

        self.status = ttk.Label(self.root, text="Disconnected", relief=tk.SUNKEN,
                                anchor=tk.W, padding=3)
        self.status.pack(fill=tk.X)

    def led(self, parent):
        c = tk.Canvas(parent, width=16, height=16, highlightthickness=0)
        c.create_oval(2, 2, 14, 14, fill="#444", outline="#111", tags="led")
        return c

    def mark_dirty(self):
        self.dirty = True

    def logm(self, text):
        self.log.insert(tk.END, text + "\n"); self.log.see(tk.END)
        if int(self.log.index("end-1c").split(".")[0]) > 3000:
            self.log.delete("1.0", "500.0")

    def pins_info(self):
        return self.dev["pins"] or DEFAULT_PINS

    # ---------------- serial ----------------
    def refresh_ports(self):
        try:
            ports = [p.device for p in comports()]
        except Exception:
            ports = []
        cur = self.port.get().strip()
        if cur and cur not in ports:
            ports.insert(0, cur)
        self.port["values"] = ports
        if ports and not cur:
            self.port.current(0)

    def toggle(self):
        (self.disconnect if self.ser else self.connect)()

    def connect(self):
        if serial is None:
            messagebox.showerror("pyserial", "python -m pip install pyserial"); return
        try:
            s = serial.Serial()
            s.port = self.port.get().strip(); s.baudrate = int(self.baud.get())
            s.timeout = 0.05; s.dtr = bool(self.v_dtr.get()); s.rts = bool(self.v_rts.get())
            s.open()
        except Exception as e:
            self.logm("cannot open: %s" % e); return
        self.ser = s; self.seq = 0; self.rx_ok = self.rx_bad = 0; self._stage = None
        self.trip_seen = False; self.rx_ever = False; self.last_rx = time.monotonic()
        self.stop = threading.Event()
        threading.Thread(target=self.reader, args=(s, self.stop), daemon=True).start()
        self.btn_conn.config(text="Disconnect"); self.logm("connected %s" % s.port)
        if self.dirty:
            self.logm("   offline edits kept - press 'Write config to ESP32' to upload them")
        self.hb()
        self.root.after(400, lambda: self.ser and self.send(T_CFG_GET, b"", "CFG_GET"))

    def disconnect(self):
        if self.stop:
            self.stop.set(); self.stop = None
        if self.hb_job:
            self.root.after_cancel(self.hb_job); self.hb_job = None
        if self.ser:
            try:
                self.ser.close()
            except Exception:
                pass
            self.ser = None
        self.pending.clear(); self.inflight = None; self.writing = False
        self._stage = None; self.trip_seen = False; self.rx_ever = False
        self.dev.update(cfg=None, pins=None, names=[""] * NUM_CH,
                        groups=[(0, "")] * NUM_GROUPS, rules=[(0, 0, 0)] * NUM_RULES,
                        flags=0, boot=0, inputs=0, outputs=0, rev=None)
        self.clear_fields()
        self.btn_conn.config(text="Connect")
        self.logm("disconnected - channel table cleared")

    def clear_fields(self):
        """Empty + disable the whole left table, groups, rules and LEDs."""
        for ch in range(NUM_CH):
            w = self.w[ch]
            w["pin"].config(text="--")
            w["name_v"].set("")
            w["mode_v"].set("in")
            w["inv_v"].set(False); w["safe_v"].set(False); w["cmd_v"].set(False)
            for k in ("name", "mode", "inv", "safe", "cmd"):
                w[k].state(["disabled"])
            w["in_led"].itemconfig("led", fill="#333")
            w["out_led"].itemconfig("led", fill="#333")
        for g in range(NUM_GROUPS):
            self.g_name[g].set(""); self.g_chans[g].set("")
        for r in range(NUM_RULES):
            self.r_gated[r].set(""); self.r_in[r].set(""); self.r_out[r].set("")
            self.r_state[r].config(text="", foreground="")
        self.dirty = False

    def reader(self, ser, stop):
        buf = bytearray()
        while not stop.is_set():
            try:
                data = ser.read(256)
            except Exception as e:
                self.q.put(("lost", str(e))); return
            for b in data:
                if b:
                    buf.append(b)
                    if len(buf) > 200:
                        buf.clear()
                elif buf:
                    self.q.put(("frame", bytes(buf))); buf.clear()

    def send(self, t, payload, desc, quiet=False):
        if not self.ser:
            self.logm("not connected"); return None
        self.seq = (self.seq + 1) & 0xFFFF
        with self.lock:
            self.ser.write(make_frame(t, self.seq, payload))
        if not quiet:
            self.logm("TX seq=%d %s" % (self.seq, desc))
        return self.seq

    def hb(self):
        self.hb_job = None
        if not self.ser:
            return
        if self.v_heart.get():
            self.send(T_HEART, b"", "", quiet=True)
        self.hb_job = self.root.after(100, self.hb)

    # ---------------- RX handling ----------------
    def tick(self):
        try:
            while True:
                k, v = self.q.get_nowait()
                if k == "log":
                    self.logm(v)
                elif k == "lost":
                    self.logm("SERIAL ERROR: %s" % v)
                    if self.ser:
                        self.disconnect()
                else:
                    self.on_frame(v)
        except queue.Empty:
            pass
        self.pump_writes()
        self.update_status()
        self.root.after(30, self.tick)

    def on_frame(self, raw):
        try:
            body = cobs_decode(raw)
            if len(body) < 5 or crc16(body[:-2]) != struct.unpack("<H", body[-2:])[0]:
                raise ValueError("crc")
        except ValueError:
            self.rx_bad += 1; return
        self.rx_ok += 1
        self.rx_ever = True; self.last_rx = time.monotonic()
        t, seq = struct.unpack("<BH", body[:3]); pl = body[3:-2]; d = self.dev
        if t == T_STATUS and len(pl) == 18:
            d["inputs"], d["outputs"], d["flags"], d["boot"] = struct.unpack("<QQBB", pl)
            if d["flags"] & 4 and not self.trip_seen:
                self.trip_seen = True
                self.logm("!! INTERLOCK RULE TRIPPED: all outputs forced to the safe state "
                          "(a gated output was on while its condition was lost, e.g. sensor A)")
            elif not d["flags"] & 4:
                self.trip_seen = False
            self.update_leds()
        elif t == T_ACK and len(pl) == 3:
            a, r = struct.unpack("<HB", pl)
            self.logm("RX ACK %d %s" % (a, RESULT.get(r, r)))
            if self.inflight and self.inflight[0] == a:
                if r:
                    self.logm("   ^ %s FAILED" % self.inflight[3])
                self.inflight = None
        elif t == T_CFG and len(pl) == 28:
            dr, sf, iv, ao, ai, dm = struct.unpack("<QQQBBH", pl)
            self._stage = dict(cfg=dict(dir=dr, safe=sf, inv=iv,
                                        addr_out=ao, addr_in=ai, diag_ms=dm),
                               names=list(d["names"]), groups=list(d["groups"]),
                               rules=list(d["rules"]))
        elif t == T_PINS and len(pl) == 72 and self._stage is not None:
            a, oc, ic = struct.unpack("<QQQ", pl[48:])
            self._stage["pins"] = dict(pins=list(pl[:48]), active=a, out_cap=oc, in_cap=ic)
        elif t == T_GROUP and len(pl) == 9 + NAME_LEN and self._stage is not None \
                and pl[0] < NUM_GROUPS:
            self._stage["groups"][pl[0]] = (struct.unpack("<Q", pl[1:9])[0], unpack_name(pl[9:]))
        elif t == T_RULE and len(pl) == 25 and self._stage is not None and pl[0] < NUM_RULES:
            self._stage["rules"][pl[0]] = struct.unpack("<QQQ", pl[1:25])
        elif t == T_NAME and len(pl) == 1 + NAME_LEN and self._stage is not None and pl[0] < NUM_CH:
            self._stage["names"][pl[0]] = unpack_name(pl[1:])
        elif t == T_CFG_END and self._stage is not None and "pins" in self._stage:
            rev = struct.unpack("<H", pl)[0]
            d.update(cfg=self._stage["cfg"], pins=self._stage["pins"], names=self._stage["names"],
                     groups=self._stage["groups"], rules=self._stage["rules"], rev=rev)
            self._stage = None
            self.logm("RX config dump complete (rev %d)" % rev)
            if not self.dirty and not self.pending and not self.inflight:
                c = d["cfg"]
                self.board = dict(addr_out=c["addr_out"], addr_in=c["addr_in"],
                                  diag_ms=c["diag_ms"])
                self.populate()
            self.update_leds()

    # ---------------- table <-> config ----------------
    def mask_text(self, mask, names=None):
        names = self.dev["names"] if names is None else names
        return ",".join((names[ch] or str(ch)) for ch in range(NUM_CH) if (mask >> ch) & 1)

    def show_config(self, c, pins):
        """Fill the table from a flat config dict (device dump or .cfg file)."""
        online = self.ser is not None
        for ch in range(NUM_CH):
            w = self.w[ch]
            cap_out = (pins["out_cap"] >> ch) & 1
            cap_in = (pins["in_cap"] >> ch) & 1
            present = cap_out or cap_in
            w["pin"].config(text=pin_text(pins["pins"][ch]))
            w["name_v"].set(c["names"][ch])
            is_out = bool((c["dir"] >> ch) & 1)
            w["mode_v"].set("out" if is_out else "in")
            w["inv_v"].set(bool((c["inv"] >> ch) & 1))
            w["safe_v"].set(bool((c["safe"] >> ch) & 1))
            w["cmd_v"].set(False)
            w["name"].state(["!disabled"] if present else ["disabled"])
            fixed = not (cap_out and cap_in)
            w["mode"].state(["disabled"] if (fixed or not present) else ["!disabled"])
            w["inv"].state(["!disabled"] if present else ["disabled"])
            w["safe"].state(["!disabled"] if (cap_out and is_out) else ["disabled"])
            w["cmd"].state(["!disabled"] if (online and is_out) else ["disabled"])
        for g in range(NUM_GROUPS):
            mask, name = c["groups"][g]
            self.g_name[g].set(name)
            self.g_chans[g].set(self.mask_text(mask, c["names"]))
        for r in range(NUM_RULES):
            gm, ri, ro = c["rules"][r]
            self.r_gated[r].set(self.mask_text(gm, c["names"]))
            self.r_in[r].set(self.mask_text(ri, c["names"]))
            self.r_out[r].set(self.mask_text(ro, c["names"]))

    def populate(self):
        d = self.dev; c = d["cfg"]
        self.show_config(dict(dir=c["dir"], safe=c["safe"], inv=c["inv"],
                              names=d["names"], groups=d["groups"], rules=d["rules"]),
                         self.pins_info())
        self.dirty = False

    def mode_changed(self, ch):
        self.mark_dirty()
        w = self.w[ch]
        cap_out = (self.pins_info()["out_cap"] >> ch) & 1
        is_out = w["mode_v"].get() == "out"
        w["safe"].state(["!disabled"] if (cap_out and is_out) else ["disabled"])
        w["cmd"].state(["!disabled"] if (self.ser and is_out) else ["disabled"])
        if not is_out:
            w["safe_v"].set(False); w["cmd_v"].set(False)

    def label(self, ch):
        return self.dev["names"][ch] or str(ch)

    def update_leds(self):
        if not self.ser:
            for ch in range(NUM_CH):
                self.w[ch]["in_led"].itemconfig("led", fill="#333")
                self.w[ch]["out_led"].itemconfig("led", fill="#333")
            return
        d = self.dev
        if d["pins"] is None or d["cfg"] is None:
            return
        for ch in range(NUM_CH):
            w = self.w[ch]; bit = 1 << ch
            if not (d["pins"]["active"] & bit):
                w["in_led"].itemconfig("led", fill="#333")
                w["out_led"].itemconfig("led", fill="#333"); continue
            isout = (d["cfg"]["dir"] >> ch) & 1
            w["in_led"].itemconfig("led",
                                   fill="#2ecc71" if (not isout and d["inputs"] & bit) else "#444")
            on = bool(d["outputs"] & bit)
            w["out_led"].itemconfig("led", fill="#3498db" if on else "#444")
            if isout:
                w["cmd_v"].set(on)
        self.update_rule_states()

    def update_rule_states(self):
        """Live state of every stored rule: OPEN, or BLOCKED + what is missing."""
        d = self.dev
        for r in range(NUM_RULES):
            gm, ri, ro = d["rules"][r]
            if not gm or not self.ser:
                self.r_state[r].config(text="", foreground="")
                continue
            miss = (ri & ~d["inputs"]) | (ro & ~d["outputs"])
            if miss:
                self.r_state[r].config(text="BLOCKED: " + self.mask_text(miss), foreground="#c0392b")
            else:
                self.r_state[r].config(text="OPEN (allowed)", foreground="#1e8449")

    def update_status(self):
        if self.ser and self.rx_ever and time.monotonic() - self.last_rx > LINK_LOST_S:
            self.logm("link lost (no frames for %.0f s) - clearing fields" % LINK_LOST_S)
            self.disconnect()
            return
        d = self.dev; f = d["flags"]
        txt = ("Connected" if self.ser else "Disconnected")
        if self.ser:
            txt += " | rx ok %d bad %d | boot %d | %s%s%s%s%s" % (
                self.rx_ok, self.rx_bad, d["boot"],
                "SAFE " if f & 1 else "RUN ", "RULE-TRIP " if f & 4 else "",
                "DEFAULT-CFG " if f & 8 else "",
                "OUT-exp " + ("ok " if f & 0x20 else "MISSING "),
                "IN-exp " + ("ok" if f & 0x40 else "MISSING"))
            if d["rev"] is not None:
                txt += " | cfg rev %d" % d["rev"]
        else:
            txt += " | offline (table cleared)"
        if self.cfg_path:
            txt += " | file %s" % os.path.basename(self.cfg_path)
        if self.dirty:
            txt += " | UNSAVED EDITS"
        self.status.config(text=txt)

    # ---------------- actions ----------------
    def resolve(self, tok):
        tok = tok.strip().upper()
        if not tok:
            return None
        if tok.isdigit() and int(tok) < NUM_CH:
            return int(tok)
        for ch in range(NUM_CH):
            n = norm_name(self.w[ch]["name_v"].get()) or ""
            if n and n == tok:
                return ch
        raise ValueError("unknown channel '%s'" % tok)

    def group_mask(self, chans, groupname=None):
        m = 0
        for tok in [t for t in chans.replace(" ", "").split(",") if t]:
            m |= 1 << self.resolve(tok)
        return m

    def cmd_toggled(self, ch):
        if not self.ser or self.dev["cfg"] is None:
            return
        bit = 1 << ch; on = bool(self.w[ch]["cmd_v"].get())
        gmask = 0
        for mask, name in self.dev["groups"]:
            if mask & bit:
                gmask |= mask
        if on and gmask:        # exclusive: others in the group go off, atomically
            payload = struct.pack("<QQ", gmask, bit)
        else:
            payload = struct.pack("<QQ", bit, bit if on else 0)
        self.send(T_SET, payload,
                  "SET ch%d=%d%s" % (ch, on, " (group select)" if on and gmask else ""))

    def all_off(self):
        c = self.dev["cfg"]
        if c:
            self.send(T_SET, struct.pack("<QQ", c["dir"], 0), "SET all off")

    def safe_state(self):
        c = self.dev["cfg"]
        if c:
            self.send(T_SET, struct.pack("<QQ", c["dir"], c["safe"] & c["dir"]), "SET safe")

    def reload(self):
        if not self.ser:
            self.logm("not connected"); return
        self.dirty = False
        self.send(T_CFG_GET, b"", "CFG_GET")

    def collect_config(self):
        """Read + validate the whole table (works offline)."""
        pins = self.pins_info()
        dr = sf = iv = 0
        names = [""] * NUM_CH
        for ch in range(NUM_CH):
            w = self.w[ch]; bit = 1 << ch
            if not ((pins["out_cap"] | pins["in_cap"]) & bit):
                continue
            nm = norm_name(w["name_v"].get())
            if nm is None:
                raise ValueError("bad name for ch%d (A-Z 0-9 _, max 15, no leading digit)" % ch)
            names[ch] = nm
            out = w["mode_v"].get() == "out"
            if out:
                dr |= bit
            if w["inv_v"].get():
                iv |= bit
            if w["safe_v"].get() and out:
                sf |= bit
        groups = []
        for g in range(NUM_GROUPS):
            gn = norm_name(self.g_name[g].get())
            if gn is None:
                raise ValueError("bad group name %d" % g)
            groups.append((self.group_mask(self.g_chans[g].get()), gn))
        rules = []
        for r in range(NUM_RULES):
            rules.append((self.group_mask(self.r_gated[r].get()),
                          self.group_mask(self.r_in[r].get()),
                          self.group_mask(self.r_out[r].get())))
        c = dict(dir=dr, safe=sf, inv=iv, names=names, groups=groups, rules=rules)
        validate_config(c, pins)
        return c

    def write_config(self):
        d = self.dev
        if not self.ser or d["pins"] is None or d["cfg"] is None:
            self.logm("connect and wait for the config dump first"); return
        try:
            c = self.collect_config()
        except ValueError as e:
            messagebox.showwarning("Config", str(e)); return
        b = self.board
        self.pending = [(T_CFG_SET,
                         struct.pack("<QQQBBH", c["dir"], c["safe"], c["inv"],
                                     b["addr_out"], b["addr_in"], b["diag_ms"]), "CFG_SET")]
        # clear groups first (members may leave the output set), then names, then groups
        for g in range(NUM_GROUPS):
            if d["groups"][g] != c["groups"][g]:
                self.pending.append((T_GROUP_SET,
                                     bytes([g]) + struct.pack("<Q", 0) + pack_name(""),
                                     "GROUP_SET %d clear" % g))
        for ch in range(NUM_CH):
            if not ((d["pins"]["out_cap"] | d["pins"]["in_cap"]) >> ch) & 1:
                continue
            if d["names"][ch] != c["names"][ch]:
                self.pending.append((T_NAME_SET, bytes([ch]) + pack_name(c["names"][ch]),
                                     "NAME_SET ch%d '%s'" % (ch, c["names"][ch])))
        for g, (m, gn) in enumerate(c["groups"]):
            if m or gn:
                self.pending.append((T_GROUP_SET,
                                     bytes([g]) + struct.pack("<Q", m) + pack_name(gn),
                                     "GROUP_SET %d '%s'" % (g, gn)))
        # rules last: they refer to names and need the final direction masks
        for r, (gm, ri, ro) in enumerate(c["rules"]):
            if d["rules"][r] != (gm, ri, ro):
                self.pending.append((T_RULE_SET, bytes([r]) + struct.pack("<QQQ", gm, ri, ro),
                                     "RULE_SET %d%s" % (r, "" if gm else " clear")))
        self.writing = True
        self.logm("writing %d items to ESP32 NV memory ..." % len(self.pending))

    def pump_writes(self):
        if not self.ser:
            return
        now = time.monotonic()
        if self.inflight:
            seq, t, pl, desc, t0, tries = self.inflight
            if now - t0 > 0.4:
                if tries >= 3:
                    self.logm("NO ACK for %s - giving up" % desc)
                    self.inflight = None; self.pending.clear()
                else:
                    s = self.send(t, pl, desc + " (retry)")
                    self.inflight = (s, t, pl, desc, now, tries + 1)
            return
        if self.pending:
            t, pl, desc = self.pending.pop(0)
            s = self.send(t, pl, desc)
            self.inflight = (s, t, pl, desc, now, 1)
        elif self.writing:
            self.writing = False; self.dirty = False
            self.send(T_CFG_GET, b"", "CFG_GET")   # re-read what the ESP32 really stored

    # ---------------- .cfg file ----------------
    def set_file(self, path):
        self.cfg_path = path
        self.file_lbl.config(text=os.path.basename(path) if path else "no file")

    def save_file(self):
        try:
            c = self.collect_config()
        except ValueError as e:
            messagebox.showwarning("Save config", str(e)); return
        path = filedialog.asksaveasfilename(
            title="Save configuration", defaultextension=".cfg",
            initialfile=os.path.basename(self.cfg_path) if self.cfg_path else "remote_io.cfg",
            filetypes=[("Klipper-style config", "*.cfg"), ("All files", "*.*")])
        if not path:
            return
        origin = ""
        if self.ser and self.dev["rev"] is not None:
            origin = " from %s (cfg rev %d)" % (self.ser.port, self.dev["rev"])
        try:
            with open(path, "w", encoding="utf-8", newline="\n") as f:
                f.write(render_cfg(c, self.pins_info(), self.board, origin))
        except OSError as e:
            messagebox.showerror("Save config", str(e)); return
        self.set_file(path)
        self.logm("saved %s" % path)

    def load_file(self):
        path = filedialog.askopenfilename(
            title="Load configuration",
            initialdir=os.path.dirname(self.cfg_path) if self.cfg_path else None,
            filetypes=[("Klipper-style config", "*.cfg"), ("All files", "*.*")])
        if not path:
            return
        try:
            with open(path, "r", encoding="utf-8-sig") as f:
                text = f.read()
        except OSError as e:
            messagebox.showerror("Load config", str(e)); return
        try:
            c = parse_cfg(text)
            validate_config(c, self.pins_info())
        except ValueError as e:
            messagebox.showerror("Load config", "%s:\n%s" % (os.path.basename(path), e))
            self.logm("load failed: %s" % e)
            return
        self.board = dict(c["board"])
        self.show_config(c, self.pins_info())
        self.dirty = True                      # keep edits, ignore incoming dumps
        self.set_file(path)
        self.logm("loaded %s (%d named channels, %d groups, %d rules)" % (
            os.path.basename(path), sum(1 for n in c["names"] if n),
            sum(1 for m, _ in c["groups"] if m), sum(1 for g, _, _ in c["rules"] if g)))
        self.logm("   press 'Write config to ESP32' to upload it"
                  if self.ser else "   offline - connect, then 'Write config to ESP32'")

    def new_file(self):
        if self.dirty and not messagebox.askyesno(
                "New config", "Discard the current unsaved edits?"):
            return
        c = dict(dir=0, safe=0, inv=0, names=[""] * NUM_CH,
                 groups=[(0, "")] * NUM_GROUPS, rules=[(0, 0, 0)] * NUM_RULES)
        self.board = dict(DEFAULT_BOARD)
        self.show_config(c, DEFAULT_PINS)
        self.set_file(None)
        self.dirty = True
        self.logm("new empty config (offline pin map) - edit, save, then write to the ESP32")

    def close(self):
        self.disconnect(); self.root.destroy()


def main():
    root = tk.Tk(); App(root); root.mainloop()


if __name__ == "__main__":
    main()