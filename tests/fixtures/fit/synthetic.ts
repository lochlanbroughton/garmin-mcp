// Builds a small SYNTHETIC running activity FIT file (no real data) with @garmin/fitsdk's Encoder.
// `npx tsx tests/fixtures/fit/synthetic.ts` regenerates synthetic.fit next to this file.
import { Encoder, Profile, type Mesg } from "@garmin/fitsdk";
import { zipSync } from "fflate";

export const SYNTH = {
  startMs: Date.UTC(2026, 0, 2, 7, 0, 0),
  seconds: 1200,
  speedMps: 3,
  ftp: 300,
  /** Lap boundaries (s). */
  laps: [0, 600],
} as const;

const DEG_TO_SEMI = 2 ** 31 / 180;
const MESG = (name: string): number => Profile.MesgNum[name]!;
const write = (e: Encoder, name: string, mesg: Record<string, unknown>) => e.onMesg(MESG(name), mesg as Mesg);

/** HR at second i: 120 for the first 300 s, then 150 to 900 s, then 175. */
export const synthHr = (i: number) => (i < 300 ? 120 : i < 900 ? 150 : 175);

export function buildSyntheticFit(opts: { power?: boolean; speedMps?: number } = {}): Uint8Array {
  const withPower = opts.power ?? true;
  const speed = opts.speedMps ?? SYNTH.speedMps;
  const e = new Encoder();
  const at = (s: number) => new Date(SYNTH.startMs + s * 1000);
  write(e, "FILE_ID", { type: "activity", manufacturer: "development", product: 1, serialNumber: 1234, timeCreated: at(0) });
  write(e, "EVENT", { timestamp: at(0), event: "timer", eventType: "start" });
  for (let i = 0; i < SYNTH.seconds; i++) {
    write(e, "RECORD", {
      timestamp: at(i),
      positionLat: Math.round((47 + i * 0.00002) * DEG_TO_SEMI),
      positionLong: Math.round((8 + i * 0.00001) * DEG_TO_SEMI),
      distance: i * speed,
      enhancedSpeed: speed,
      enhancedAltitude: 400 + 10 * Math.sin(i / 60),
      heartRate: synthHr(i),
      cadence: 85,
      ...(withPower ? { power: 250 + (i % 10) } : {}),
      temperature: 20,
    });
  }
  for (const [k, start] of SYNTH.laps.entries()) {
    const end = SYNTH.laps[k + 1] ?? SYNTH.seconds;
    const dur = end - start;
    write(e, "LAP", {
      messageIndex: k,
      timestamp: at(end),
      startTime: at(start),
      totalElapsedTime: dur,
      totalTimerTime: dur,
      totalDistance: dur * speed,
      enhancedAvgSpeed: speed,
      avgHeartRate: 140 + k * 20,
      maxHeartRate: 175,
      avgPower: 255,
      totalAscent: 12,
      event: "lap",
      eventType: "stop",
      sport: "running",
    });
  }
  write(e, "EVENT", { timestamp: at(SYNTH.seconds), event: "timer", eventType: "stopAll" });
  write(e, "SESSION", {
    messageIndex: 0,
    timestamp: at(SYNTH.seconds),
    startTime: at(0),
    totalElapsedTime: SYNTH.seconds,
    totalTimerTime: SYNTH.seconds,
    totalDistance: SYNTH.seconds * speed,
    enhancedAvgSpeed: speed,
    avgHeartRate: 150,
    maxHeartRate: 175,
    avgPower: 255,
    thresholdPower: SYNTH.ftp,
    totalAscent: 24,
    totalCalories: 300,
    sport: "running",
    subSport: "generic",
    firstLapIndex: 0,
    numLaps: SYNTH.laps.length,
  });
  write(e, "ACTIVITY", { timestamp: at(SYNTH.seconds), numSessions: 1, type: "manual", event: "activity", eventType: "stop", totalTimerTime: SYNTH.seconds });
  return e.close();
}

/** Garmin's download wraps the FIT in a ZIP. */
export function zipFit(fit: Uint8Array, name = "1_ACTIVITY.fit"): Uint8Array {
  return zipSync({ [name]: fit });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { writeFileSync } = await import("node:fs");
  writeFileSync(new URL("./synthetic.fit", import.meta.url), buildSyntheticFit());
  console.log("wrote synthetic.fit");
}
