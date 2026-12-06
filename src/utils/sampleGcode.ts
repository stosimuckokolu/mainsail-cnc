import { GCodeFileItem } from '../types/cnc';

export const SAMPLE_GCODE_FILES: GCodeFileItem[] = [
  {
    name: 'scm_tech99l_cabinet_door_q4.nc',
    sizeBytes: 4280,
    modified: '2026-11-19 07:00',
    source: 'sample',
    content: `; SCM Tech 99L — Quadrant 4 Full CNC G-Code Program
; Demonstrates: G54, G81/G83 canned drilling, G2/G3 arcs, G4 dwell, G53 park, M7/M8/M9, T0/T1..T5/T21/T30
G21 ; Millimeters
G90 ; Absolute positioning
G94 ; Feedrate mm/min
G17 ; XY plane
G40 ; Cancel cutter comp
G49 ; Cancel tool length offset
G54 ; Quadrant 4 Stop Origin (Rear-Left Pin)

; --- 1. Main Spindle Pocket & Hinge Bore (T0) ---
T0 M6
M8 ; Dust hood / Vacuum on
M3 S18000
G4 P350 ; Wait for VFD spin-up (350ms)
G0 Z45.000
G0 X80.000 Y-80.000
G0 Z5.000
G1 Z-6.000 F1800
G1 X820.000 Y-80.000 F5500
G1 X820.000 Y-520.000 F5500
G1 X80.000 Y-520.000 F5500
G1 X80.000 Y-80.000 F5500
G0 Z30.000

; --- Center Circular Hinge Recess (G2 CW) ---
G0 X450.000 Y-300.000
G0 Z5.000
G1 Z-8.000 F1400
G1 X495.000 Y-300.000 F4200
G2 X495.000 Y-300.000 I-45.000 J0.000 F4200
G0 Z35.000
M5

; --- 2. Grooving Saw Back Rabbet Pass (T30 Circular Saw via RS-422) ---
T30 M6
M7 ; Air blast on
M3 S4500
G0 X40.000 Y-565.000
G0 Z5.000
G1 Z-7.500 F1600
G1 X860.000 Y-565.000 F6500
G0 Z40.000
M5

; --- 3. Canned Peck Drilling Cycle (G83 + G98 + G80) on Top Boring Block ---
T1 M6
M3 S4000
G0 Z35.000
G98 G83 X37.000 Y-128.000 Z-15.000 R3.000 Q5.000 F1400
T2
X37.000 Y-256.000
T3
X37.000 Y-384.000
T4
X863.000 Y-128.000
T5
X863.000 Y-384.000
G80 ; Cancel canned cycle
M5

; --- 4. Side Edge Dowel Boring (T21 Horizontal X+) ---
T21 M6
M3 S4000
G0 X-15.000 Y-150.000
G0 Z-11.000
G1 X22.000 Y-150.000 F1200
G0 X-15.000 Y-150.000
G0 X-15.000 Y-450.000
G1 X22.000 Y-450.000 F1200
G0 X-15.000 Y-450.000

M9 ; Coolant / Dust hood off
M5
G53 G0 Z160.000 ; Machine coordinate safe park
G53 G0 X0.000 Y0.000
M30 ; End & rewind
`,
  },
  {
    name: '32mm_canned_drilling_g81_g83.nc',
    sizeBytes: 2040,
    modified: '2026-11-18 18:40',
    source: 'sample',
    content: `; SCM Tech 99L — System 32 Canned Drilling (G81 & G83)
G21 G90 G17 G54
T1 M6
M3 S4000
G0 Z35.000

; Standard G81 shelf pin row (modal XY repeats)
G99 G81 X100.000 Y-37.000 Z-12.000 R3.000 F1600
X164.000 Y-37.000
X228.000 Y-37.000
X292.000 Y-37.000
X356.000 Y-37.000
X420.000 Y-37.000
G80

; Deep peck drilling G83 on rear row
G98 G83 X100.000 Y-520.000 Z-18.000 R3.000 Q6.000 F1200
X420.000 Y-520.000
G80

G53 G0 Z150.000
M5
G0 X0.000 Y0.000
M30
`,
  },
  {
    name: 'grooving_saw_contour_q4.nc',
    sizeBytes: 1620,
    modified: '2026-11-15 11:15',
    source: 'sample',
    content: `; SCM Tech 99L — Circular Grooving Saw + Outer Trim (Quadrant 4)
G21 G90 G54

; X-Axis Grooving Saw Slots (T30)
T30 M6
M3 S4500
G0 Z40.000
G0 X20.000 Y-180.000
G0 Z5.000
G1 Z-8.000 F1800
G1 X780.000 Y-180.000 F7000
G0 Z35.000

G0 X20.000 Y-360.000
G0 Z5.000
G1 Z-8.000 F1800
G1 X780.000 Y-360.000 F7000
G0 Z45.000
M5

; Outer Rounded Trim (T0 Main Spindle)
T0 M6
M8
M3 S18000
G0 X30.000 Y0.000
G0 Z5.000
G1 Z-18.000 F1600
G1 X770.000 Y0.000 F6000
G2 X800.000 Y-30.000 I0.000 J-30.000 F5000
G1 X800.000 Y-570.000 F6000
G2 X770.000 Y-600.000 I-30.000 J0.000 F5000
G1 X30.000 Y-600.000 F6000
G2 X0.000 Y-570.000 I0.000 J30.000 F5000
G1 X0.000 Y-30.000 F6000
G2 X30.000 Y0.000 I30.000 J0.000 F5000

M9
M5
G53 G0 Z150.000
G0 X0.000 Y0.000
M30
`,
  },
];
