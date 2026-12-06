import { CncModalState, MoveType, ParsedGCode, ToolpathSegment, Vec3, WcsName } from '../types/cnc';

interface ParserState {
  pos: Vec3;
  absolute: boolean;
  arcAbsolute: boolean; // G90.1 true, G91.1 false (default)
  unitsScale: number;   // 1 for mm (G21), 25.4 for inches (G20)
  motionMode: 0 | 1 | 2 | 3 | 80 | 81 | 82 | 83 | 85;
  plane: 17 | 18 | 19;
  feedMode: 93 | 94;
  wcs: WcsName;
  cutterComp: 40 | 41 | 42;
  toolLengthComp: 43 | 49;
  retractMode: 98 | 99;
  feedrate: number;
  spindleRpm: number;
  spindleDir: 'M3' | 'M4' | 'M5';
  coolantMist: boolean;
  coolantFlood: boolean;
  toolCode: number;
  activeH: number;
  activeD: number;
  g92Offset: Vec3;
  // Canned cycle sticky parameters
  cannedInitialZ: number;
  cannedZ: number;
  cannedR: number;
  cannedQ: number; // peck depth
  cannedP: number; // dwell ms
}

const ARC_STEP_MM = 0.8;

function stripComments(rawLine: string): string {
  return rawLine
    .replace(/\([^)]*\)/g, '')
    .replace(/;.*$/, '')
    .trim();
}

function parseWords(cleanLine: string): Array<{ letter: string; value: number }> {
  const words: Array<{ letter: string; value: number }> = [];
  const regex = /([A-Za-z])\s*([+-]?(?:\d+\.?\d*|\.\d+))/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(cleanLine)) !== null) {
    words.push({
      letter: match[1].toUpperCase(),
      value: parseFloat(match[2]),
    });
  }
  return words;
}

function snapshotModals(st: ParserState): Partial<CncModalState> {
  return {
    motionMode: st.motionMode,
    plane: st.plane,
    distanceMode: st.absolute ? 90 : 91,
    arcIjkMode: st.arcAbsolute ? 90.1 : 91.1,
    units: st.unitsScale === 25.4 ? 20 : 21,
    feedMode: st.feedMode,
    wcs: st.wcs,
    cutterComp: st.cutterComp,
    toolLengthComp: st.toolLengthComp,
    retractMode: st.retractMode,
    spindleState: st.spindleDir,
    coolantMist: st.coolantMist,
    coolantFlood: st.coolantFlood,
    activeH: st.activeH,
    activeD: st.activeD,
  };
}

function subdivideArc(
  start: Vec3,
  end: Vec3,
  clockwise: boolean,
  plane: 17 | 18 | 19,
  arcAbsolute: boolean,
  iVal: number | undefined,
  jVal: number | undefined,
  kVal: number | undefined,
  rVal: number | undefined,
): Vec3[] {
  const getUV = (p: Vec3): [number, number, number] => {
    if (plane === 17) return [p.x, p.y, p.z];
    if (plane === 18) return [p.z, p.x, p.y];
    return [p.y, p.z, p.x];
  };
  const fromUV = (u: number, v: number, w: number): Vec3 => {
    if (plane === 17) return { x: u, y: v, z: w };
    if (plane === 18) return { x: v, y: w, z: u };
    return { x: w, y: u, z: v };
  };

  const [su, sv, sw] = getUV(start);
  const [eu, ev, ew] = getUV(end);

  let cu = su;
  let cv = sv;

  if (iVal !== undefined || jVal !== undefined || kVal !== undefined) {
    if (arcAbsolute) {
      if (plane === 17) {
        cu = iVal ?? su;
        cv = jVal ?? sv;
      } else if (plane === 18) {
        cu = kVal ?? su;
        cv = iVal ?? sv;
      } else {
        cu = jVal ?? su;
        cv = kVal ?? sv;
      }
    } else {
      if (plane === 17) {
        cu = su + (iVal ?? 0);
        cv = sv + (jVal ?? 0);
      } else if (plane === 18) {
        cu = su + (kVal ?? 0);
        cv = sv + (iVal ?? 0);
      } else {
        cu = su + (jVal ?? 0);
        cv = sv + (kVal ?? 0);
      }
    }
  } else if (rVal !== undefined && rVal !== 0) {
    const du = eu - su;
    const dv = ev - sv;
    const chord = Math.hypot(du, dv);
    if (chord < 1e-6) return [end];
    const r = Math.abs(rVal);
    const halfChord = Math.min(r, chord / 2);
    const h = Math.sqrt(Math.max(0, r * r - halfChord * halfChord));
    const mu = (su + eu) / 2;
    const mv = (sv + ev) / 2;
    const nu = -dv / chord;
    const nv = du / chord;
    const sign = (clockwise ? -1 : 1) * (rVal > 0 ? 1 : -1);
    cu = mu + sign * h * nu;
    cv = mv + sign * h * nv;
  } else {
    return [end];
  }

  const radius = Math.hypot(su - cu, sv - cv);
  if (radius < 1e-5) return [end];

  const startAngle = Math.atan2(sv - cv, su - cu);
  const endAngle = Math.atan2(ev - cv, eu - cu);
  let sweep = endAngle - startAngle;

  if (clockwise) {
    if (sweep >= 0) sweep -= Math.PI * 2;
    if (Math.hypot(eu - su, ev - sv) < 1e-4) sweep = -Math.PI * 2;
  } else {
    if (sweep <= 0) sweep += Math.PI * 2;
    if (Math.hypot(eu - su, ev - sv) < 1e-4) sweep = Math.PI * 2;
  }

  const arcLen = Math.abs(sweep) * radius;
  const steps = Math.max(6, Math.min(180, Math.ceil(arcLen / ARC_STEP_MM)));
  const points: Vec3[] = [];
  for (let s = 1; s <= steps; s++) {
    const t = s / steps;
    const ang = startAngle + sweep * t;
    const u = cu + radius * Math.cos(ang);
    const v = cv + radius * Math.sin(ang);
    const w = sw + (ew - sw) * t;
    points.push(fromUV(u, v, w));
  }
  points[points.length - 1] = { ...end };
  return points;
}

export function parseGCode(
  source: string,
  defaultRapidFeed = 14000,
  defaultCutFeed = 4500,
): ParsedGCode {
  const lines = source.split(/\r?\n/);
  const segments: ToolpathSegment[] = [];

  const state: ParserState = {
    pos: { x: 0, y: 0, z: 45 },
    absolute: true,
    arcAbsolute: false,
    unitsScale: 1,
    motionMode: 0,
    plane: 17,
    feedMode: 94,
    wcs: 'G54',
    cutterComp: 40,
    toolLengthComp: 49,
    retractMode: 98,
    feedrate: defaultCutFeed,
    spindleRpm: 0,
    spindleDir: 'M5',
    coolantMist: false,
    coolantFlood: false,
    toolCode: 0,
    activeH: 0,
    activeD: 0,
    g92Offset: { x: 0, y: 0, z: 0 },
    cannedInitialZ: 45,
    cannedZ: -10,
    cannedR: 3,
    cannedQ: 5,
    cannedP: 0,
  };

  const min: Vec3 = { x: Infinity, y: Infinity, z: Infinity };
  const max: Vec3 = { x: -Infinity, y: -Infinity, z: -Infinity };
  let totalLengthMm = 0;
  let cutLengthMm = 0;
  let rapidLengthMm = 0;
  let estimatedTimeSec = 0;

  const updateBounds = (p: Vec3) => {
    if (p.x < min.x) min.x = p.x;
    if (p.y < min.y) min.y = p.y;
    if (p.z < min.z) min.z = p.z;
    if (p.x > max.x) max.x = p.x;
    if (p.y > max.y) max.y = p.y;
    if (p.z > max.z) max.z = p.z;
  };

  const pushSegment = (
    from: Vec3,
    to: Vec3,
    type: MoveType,
    feed: number,
    lineNumber: number,
    extra?: Partial<ToolpathSegment>,
  ) => {
    const dist = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z);
    if (dist < 1e-5 && !extra?.dwellMs && !extra?.pauseMode && !extra?.switchWcs) {
      return;
    }
    const effectiveFeed = state.feedMode === 93 && feed > 0 && dist > 0 ? dist * feed : feed;
    segments.push({
      start: { ...from },
      end: { ...to },
      type,
      feedrate: Math.max(1, effectiveFeed),
      lineNumber,
      spindleRpm: state.spindleRpm,
      spindleDir: state.spindleDir,
      toolCode: state.toolCode,
      coolantMist: state.coolantMist,
      coolantFlood: state.coolantFlood,
      modalsSnapshot: snapshotModals(state),
      ...extra,
    });
    updateBounds(from);
    updateBounds(to);
    totalLengthMm += dist;
    if (type === 'rapid') rapidLengthMm += dist;
    else cutLengthMm += dist;
    estimatedTimeSec += (dist / Math.max(1, effectiveFeed)) * 60;
    if (extra?.dwellMs) estimatedTimeSec += extra.dwellMs / 1000;
  };

  for (let idx = 0; idx < lines.length; idx++) {
    const clean = stripComments(lines[idx]);
    if (!clean) continue;

    const words = parseWords(clean);
    if (words.length === 0) continue;

    let hasMotionCoords = false;
    let targetX: number | undefined;
    let targetY: number | undefined;
    let targetZ: number | undefined;
    let iVal: number | undefined;
    let jVal: number | undefined;
    let kVal: number | undefined;
    let rVal: number | undefined;
    let pVal: number | undefined;
    let qVal: number | undefined;
    let sVal: number | undefined;
    let isHomeCmd = false;
    let isProbeCmd = false;
    let isMachineMove = false; // G53 non-modal
    let isG92Cmd = false;
    let isG92Reset = false;
    let dwellMs = 0;
    let pauseMode: 'M0' | 'M1' | 'M2' | 'M30' | undefined;
    let switchedWcs: WcsName | undefined;
    let enteredCanned = false;
    const homeAxes = { x: false, y: false, z: false };

    for (const { letter, value } of words) {
      switch (letter) {
        case 'G': {
          const raw = Math.round(value * 10) / 10;
          if (raw === 0) state.motionMode = 0;
          else if (raw === 1) state.motionMode = 1;
          else if (raw === 2) state.motionMode = 2;
          else if (raw === 3) state.motionMode = 3;
          else if (raw === 4) {
            // Dwell handled via P or S on the same line
          } else if (raw === 17) state.plane = 17;
          else if (raw === 18) state.plane = 18;
          else if (raw === 19) state.plane = 19;
          else if (raw === 20) state.unitsScale = 25.4;
          else if (raw === 21) state.unitsScale = 1;
          else if (raw === 28 || raw === 28.1) isHomeCmd = true;
          else if (raw === 38.2 || raw === 38.3) isProbeCmd = true;
          else if (raw === 40) state.cutterComp = 40;
          else if (raw === 41) state.cutterComp = 41;
          else if (raw === 42) state.cutterComp = 42;
          else if (raw === 43) state.toolLengthComp = 43;
          else if (raw === 49) {
            state.toolLengthComp = 49;
            state.activeH = 0;
          } else if (raw === 53) isMachineMove = true;
          else if (raw >= 54 && raw <= 59) {
            const wcsName = `G${Math.round(raw)}` as WcsName;
            state.wcs = wcsName;
            switchedWcs = wcsName;
          } else if (raw === 80) state.motionMode = 80;
          else if (raw === 81 || raw === 82 || raw === 83 || raw === 85) {
            state.motionMode = raw;
            enteredCanned = true;
          } else if (raw === 90) state.absolute = true;
          else if (raw === 91) state.absolute = false;
          else if (raw === 90.1) state.arcAbsolute = true;
          else if (raw === 91.1) state.arcAbsolute = false;
          else if (raw === 92) isG92Cmd = true;
          else if (raw === 92.1) isG92Reset = true;
          else if (raw === 93) state.feedMode = 93;
          else if (raw === 94) state.feedMode = 94;
          else if (raw === 98) state.retractMode = 98;
          else if (raw === 99) state.retractMode = 99;
          break;
        }
        case 'M': {
          const code = Math.round(value);
          if (code === 0) pauseMode = 'M0';
          else if (code === 1) pauseMode = 'M1';
          else if (code === 2) pauseMode = 'M2';
          else if (code === 30) pauseMode = 'M30';
          else if (code === 3) {
            state.spindleDir = 'M3';
            if (state.spindleRpm === 0) state.spindleRpm = 14000;
          } else if (code === 4) {
            state.spindleDir = 'M4';
            if (state.spindleRpm === 0) state.spindleRpm = 14000;
          } else if (code === 5) {
            state.spindleDir = 'M5';
            state.spindleRpm = 0;
          } else if (code === 7) state.coolantMist = true;
          else if (code === 8) state.coolantFlood = true;
          else if (code === 9) {
            state.coolantMist = false;
            state.coolantFlood = false;
          }
          break;
        }
        case 'T':
          state.toolCode = Math.round(value);
          break;
        case 'H':
          state.activeH = Math.round(value);
          break;
        case 'D':
          state.activeD = Math.round(value);
          break;
        case 'S':
          sVal = value;
          break;
        case 'F':
          if (value > 0) state.feedrate = value * state.unitsScale;
          break;
        case 'P':
          pVal = value;
          break;
        case 'Q':
          qVal = value * state.unitsScale;
          break;
        case 'X':
          if (isHomeCmd) homeAxes.x = true;
          else {
            targetX = value * state.unitsScale;
            hasMotionCoords = true;
          }
          break;
        case 'Y':
          if (isHomeCmd) homeAxes.y = true;
          else {
            targetY = value * state.unitsScale;
            hasMotionCoords = true;
          }
          break;
        case 'Z':
          if (isHomeCmd) homeAxes.z = true;
          else {
            targetZ = value * state.unitsScale;
            hasMotionCoords = true;
          }
          break;
        case 'I':
          iVal = value * state.unitsScale;
          break;
        case 'J':
          jVal = value * state.unitsScale;
          break;
        case 'K':
          kVal = value * state.unitsScale;
          break;
        case 'R':
          rVal = value * state.unitsScale;
          break;
      }
    }

    // Handle G4 Dwell vs S Spindle RPM
    const isG4 = words.some((w) => w.letter === 'G' && Math.round(w.value) === 4);
    if (isG4) {
      if (pVal !== undefined) {
        // LinuxCNC/Klipper G4 P<ms> (or seconds if small; Klipper uses P in ms!)
        dwellMs = Math.max(0, pVal);
      } else if (sVal !== undefined) {
        dwellMs = Math.max(0, sVal * 1000);
      }
      if (dwellMs > 0) {
        pushSegment(state.pos, state.pos, 'rapid', defaultRapidFeed, idx, { dwellMs });
      }
      continue;
    } else if (sVal !== undefined) {
      state.spindleRpm = Math.max(0, sVal);
    }

    if (isG92Reset) {
      state.g92Offset = { x: 0, y: 0, z: 0 };
      continue;
    }
    if (isG92Cmd) {
      if (targetX !== undefined) state.g92Offset.x = state.pos.x - targetX;
      if (targetY !== undefined) state.g92Offset.y = state.pos.y - targetY;
      if (targetZ !== undefined) state.g92Offset.z = state.pos.z - targetZ;
      continue;
    }

    if (pauseMode) {
      pushSegment(state.pos, state.pos, 'rapid', defaultRapidFeed, idx, { pauseMode });
      continue;
    }

    if (switchedWcs && !hasMotionCoords) {
      pushSegment(state.pos, state.pos, 'rapid', defaultRapidFeed, idx, {
        switchWcs: switchedWcs,
      });
      continue;
    }

    if (isHomeCmd) {
      const homeAll = !homeAxes.x && !homeAxes.y && !homeAxes.z;
      const next: Vec3 = {
        x: homeAll || homeAxes.x ? 0 : state.pos.x,
        y: homeAll || homeAxes.y ? 0 : state.pos.y,
        z: homeAll || homeAxes.z ? 120 : state.pos.z,
      };
      pushSegment(state.pos, next, 'rapid', defaultRapidFeed, idx, { isMachineCoords: true });
      state.pos = next;
      continue;
    }

    // Canned drilling / boring cycles (G81, G82, G83, G85)
    if (
      state.motionMode === 81 ||
      state.motionMode === 82 ||
      state.motionMode === 83 ||
      state.motionMode === 85
    ) {
      if (enteredCanned) {
        state.cannedInitialZ = state.pos.z;
      }
      if (targetZ !== undefined) {
        state.cannedZ = state.absolute ? targetZ : state.pos.z + targetZ;
      }
      if (rVal !== undefined) {
        state.cannedR = state.absolute ? rVal : state.pos.z + rVal;
      }
      if (qVal !== undefined && qVal > 0) {
        state.cannedQ = qVal;
      }
      if (pVal !== undefined && pVal >= 0) {
        state.cannedP = pVal;
      }

      if (hasMotionCoords) {
        const holeX =
          targetX !== undefined
            ? state.absolute
              ? targetX
              : state.pos.x + targetX
            : state.pos.x;
        const holeY =
          targetY !== undefined
            ? state.absolute
              ? targetY
              : state.pos.y + targetY
            : state.pos.y;
        const retractZ =
          state.retractMode === 98
            ? Math.max(state.cannedInitialZ, state.cannedR)
            : state.cannedR;

        // 1. Rapid XY at safe Z
        const xyPos: Vec3 = { x: holeX, y: holeY, z: state.pos.z };
        pushSegment(state.pos, xyPos, 'rapid', defaultRapidFeed, idx);

        // 2. Rapid Z to R-plane
        const rPos: Vec3 = { x: holeX, y: holeY, z: state.cannedR };
        pushSegment(xyPos, rPos, 'rapid', defaultRapidFeed, idx);

        if (state.motionMode === 83) {
          // Peck drilling cycle G83 with Q pecks
          const peck = Math.max(0.5, state.cannedQ);
          let curZ = state.cannedR;
          let prev = rPos;
          while (curZ > state.cannedZ + 1e-4) {
            const nextZ = Math.max(state.cannedZ, curZ - peck);
            const bottom: Vec3 = { x: holeX, y: holeY, z: nextZ };
            pushSegment(prev, bottom, 'plunge', state.feedrate, idx);
            if (nextZ > state.cannedZ + 1e-4) {
              // Chip break / full retract to R plane, then rapid back just above previous cut
              pushSegment(bottom, rPos, 'rapid', defaultRapidFeed, idx);
              const approachZ = Math.min(state.cannedR, nextZ + 0.6);
              const approach: Vec3 = { x: holeX, y: holeY, z: approachZ };
              pushSegment(rPos, approach, 'rapid', defaultRapidFeed, idx);
              prev = approach;
            } else {
              prev = bottom;
            }
            curZ = nextZ;
          }
          const finalPos: Vec3 = { x: holeX, y: holeY, z: retractZ };
          pushSegment(prev, finalPos, 'rapid', defaultRapidFeed, idx);
          state.pos = finalPos;
        } else {
          // G81, G82 (with dwell), G85 (feed out)
          const bottom: Vec3 = { x: holeX, y: holeY, z: state.cannedZ };
          pushSegment(rPos, bottom, 'plunge', state.feedrate, idx, {
            dwellMs: state.motionMode === 82 ? state.cannedP : undefined,
          });
          const outPos: Vec3 = { x: holeX, y: holeY, z: retractZ };
          pushSegment(
            bottom,
            outPos,
            state.motionMode === 85 ? 'cut' : 'rapid',
            state.motionMode === 85 ? state.feedrate : defaultRapidFeed,
            idx,
          );
          state.pos = outPos;
        }
      }
      continue;
    }

    if (!hasMotionCoords && iVal === undefined && jVal === undefined && kVal === undefined) {
      if (switchedWcs) {
        pushSegment(state.pos, state.pos, 'rapid', defaultRapidFeed, idx, {
          switchWcs: switchedWcs,
        });
      }
      continue;
    }

    const endPos: Vec3 = state.absolute
      ? {
          x: targetX !== undefined ? targetX : state.pos.x,
          y: targetY !== undefined ? targetY : state.pos.y,
          z: targetZ !== undefined ? targetZ : state.pos.z,
        }
      : {
          x: state.pos.x + (targetX ?? 0),
          y: state.pos.y + (targetY ?? 0),
          z: state.pos.z + (targetZ ?? 0),
        };

    if (isProbeCmd) {
      pushSegment(state.pos, endPos, 'plunge', Math.min(state.feedrate, 450), idx);
      state.pos = endPos;
      continue;
    }

    if (state.motionMode === 2 || state.motionMode === 3) {
      const arcPoints = subdivideArc(
        state.pos,
        endPos,
        state.motionMode === 2,
        state.plane,
        state.arcAbsolute,
        iVal,
        jVal,
        kVal,
        rVal,
      );
      let prev = { ...state.pos };
      for (const pt of arcPoints) {
        pushSegment(prev, pt, 'arc', state.feedrate, idx, {
          isMachineCoords: isMachineMove,
        });
        prev = pt;
      }
      state.pos = endPos;
    } else if (state.motionMode === 0 || state.motionMode === 1) {
      let moveType: MoveType = state.motionMode === 0 ? 'rapid' : 'cut';
      if (
        moveType === 'cut' &&
        endPos.z < state.pos.z &&
        Math.hypot(endPos.x - state.pos.x, endPos.y - state.pos.y) < 0.05
      ) {
        moveType = 'plunge';
      }
      const feed = moveType === 'rapid' ? defaultRapidFeed : state.feedrate;
      pushSegment(state.pos, endPos, moveType, feed, idx, {
        isMachineCoords: isMachineMove,
        switchWcs: switchedWcs,
      });
      state.pos = endPos;
    }
  }

  if (min.x === Infinity) {
    min.x = 0;
    min.y = 0;
    min.z = 0;
    max.x = 0;
    max.y = 0;
    max.z = 0;
  }

  return {
    segments,
    lines,
    bounds: { min, max },
    totalLengthMm,
    cutLengthMm,
    rapidLengthMm,
    estimatedTimeSec,
  };
}
