/**
 * Largest-Triangle-Three-Buckets downsampling (Steinarsson 2013).
 *
 * `lttbIndices` picks which sample indices to keep, so callers can apply the same selection to several
 * aligned columns (time, HR, speed, lat/lon, ...). Always keeps the first and last sample.
 * Null y values are carried forward from the previous non-null value (or 0 before the first one) for
 * the area calculation only; the caller's data is not changed.
 */
export function lttbIndices(x: ArrayLike<number>, y: ArrayLike<number | null | undefined>, threshold: number): number[] {
  const n = x.length;
  if (threshold >= n || n <= 2) return Array.from({ length: n }, (_, i) => i);
  if (threshold < 3) threshold = 3;

  const ys = new Float64Array(n);
  let last = 0;
  let seen = false;
  for (let i = 0; i < n; i++) {
    const v = y[i];
    if (v !== null && v !== undefined && Number.isFinite(v)) {
      last = v;
      if (!seen) {
        // Back-fill leading nulls with the first real value so they don't create a fake spike.
        for (let j = 0; j < i; j++) ys[j] = v;
        seen = true;
      }
    }
    ys[i] = last;
  }

  const out: number[] = [0];
  const every = (n - 2) / (threshold - 2);
  let a = 0;
  for (let i = 0; i < threshold - 2; i++) {
    // Average point of the next bucket.
    let avgStart = Math.floor((i + 1) * every) + 1;
    let avgEnd = Math.min(Math.floor((i + 2) * every) + 1, n);
    if (avgStart >= n) avgStart = n - 1;
    if (avgEnd <= avgStart) avgEnd = avgStart + 1;
    let avgX = 0;
    let avgY = 0;
    for (let j = avgStart; j < avgEnd; j++) {
      avgX += x[j]!;
      avgY += ys[j]!;
    }
    const len = avgEnd - avgStart;
    avgX /= len;
    avgY /= len;

    // This bucket.
    const start = Math.floor(i * every) + 1;
    const end = Math.min(Math.floor((i + 1) * every) + 1, n - 1);
    const ax = x[a]!;
    const ay = ys[a]!;
    let maxArea = -1;
    let next = start;
    for (let j = start; j < end; j++) {
      const area = Math.abs((ax - avgX) * (ys[j]! - ay) - (ax - x[j]!) * (avgY - ay));
      if (area > maxArea) {
        maxArea = area;
        next = j;
      }
    }
    out.push(next);
    a = next;
  }
  out.push(n - 1);
  return out;
}

/** Downsamples `[x, y]` points to at most `threshold` points. */
export function lttb(points: Array<[number, number]>, threshold: number): Array<[number, number]> {
  const idx = lttbIndices(
    points.map((p) => p[0]),
    points.map((p) => p[1]),
    threshold,
  );
  return idx.map((i) => points[i]!);
}

/** Applies an index selection to an array (helper for columnar data). */
export function pick<T>(arr: readonly T[], idx: readonly number[]): T[] {
  const out = new Array<T>(idx.length);
  for (let i = 0; i < idx.length; i++) out[i] = arr[idx[i]!]!;
  return out;
}
