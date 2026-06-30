/**
 * Heuristic image quality check.
 *
 * Replaces the manual "Product + category + hero images reviewed for
 * blurriness/stretchiness" item from the Hana go-live checklist with
 * three programmatic signals:
 *
 *   1. Reachability — image returns 2xx
 *   2. Tininess — natural width OR height < 200px (likely placeholder)
 *   3. Aspect-ratio mismatch — when the HTML <img> has explicit width &
 *      height attributes, compare against the file's natural aspect.
 *      A >10% mismatch means the image is being squashed/stretched.
 *
 * We deliberately do NOT do CV-style blur detection (Laplacian variance)
 * — it's noisy without per-template tuning and CPU-heavy.
 *
 * `sharp` is used for fast metadata reads (~3ms per image) and never
 * decodes the full pixel buffer.
 */
import sharp from "sharp";

const FETCH_TIMEOUT_MS = 8_000;
const MAX_IMAGES_PER_PAGE = 30;
const MIN_DIMENSION_PX = 200; // anything smaller is likely an icon/placeholder
const ASPECT_TOLERANCE = 0.1; // 10% mismatch threshold

export type ImageInspectInput = {
  src: string; // resolved URL
  /** Width attribute from <img>, if any. */
  htmlWidth: number | null;
  /** Height attribute from <img>, if any. */
  htmlHeight: number | null;
};

export type ImageInspectResult = {
  src: string;
  natural: { width: number; height: number } | null;
  reachable: boolean;
  tiny: boolean;
  aspectMismatch: boolean;
  /** Optional human-readable problem reason, null when image is fine. */
  problem: string | null;
};

async function fetchWithTimeout(url: string): Promise<Response | null> {
  try {
    return await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { "user-agent": "MonitoringSystemBot/1.0 (+SEO audit)" },
    });
  } catch {
    return null;
  }
}

export async function inspectImage(
  input: ImageInspectInput
): Promise<ImageInspectResult> {
  const res = await fetchWithTimeout(input.src);
  if (!res || !res.ok) {
    return {
      src: input.src,
      natural: null,
      reachable: false,
      tiny: false,
      aspectMismatch: false,
      problem: res ? `HTTP ${res.status}` : "unreachable",
    };
  }

  let bytes: ArrayBuffer;
  try {
    bytes = await res.arrayBuffer();
  } catch {
    return {
      src: input.src,
      natural: null,
      reachable: false,
      tiny: false,
      aspectMismatch: false,
      problem: "Could not read image bytes",
    };
  }

  let meta: { width?: number; height?: number };
  try {
    meta = await sharp(Buffer.from(bytes)).metadata();
  } catch (e: any) {
    return {
      src: input.src,
      natural: null,
      reachable: true,
      tiny: false,
      aspectMismatch: false,
      problem: `Decode failed: ${e?.message ?? "unknown"}`,
    };
  }
  if (!meta.width || !meta.height) {
    return {
      src: input.src,
      natural: null,
      reachable: true,
      tiny: false,
      aspectMismatch: false,
      problem: "No dimension metadata",
    };
  }

  const natural = { width: meta.width, height: meta.height };
  const tiny =
    natural.width < MIN_DIMENSION_PX || natural.height < MIN_DIMENSION_PX;

  let aspectMismatch = false;
  if (
    input.htmlWidth &&
    input.htmlHeight &&
    input.htmlWidth > 0 &&
    input.htmlHeight > 0
  ) {
    const htmlAspect = input.htmlWidth / input.htmlHeight;
    const naturalAspect = natural.width / natural.height;
    aspectMismatch =
      Math.abs(htmlAspect - naturalAspect) / naturalAspect > ASPECT_TOLERANCE;
  }

  let problem: string | null = null;
  if (tiny) {
    problem = `Tiny (${natural.width}×${natural.height} — likely placeholder/icon)`;
  } else if (aspectMismatch) {
    const htmlAspect = input.htmlWidth! / input.htmlHeight!;
    const naturalAspect = natural.width / natural.height;
    problem = `Stretched: rendered ${input.htmlWidth}×${input.htmlHeight} (aspect ${htmlAspect.toFixed(2)}) but natural ${natural.width}×${natural.height} (aspect ${naturalAspect.toFixed(2)})`;
  }

  return {
    src: input.src,
    natural,
    reachable: true,
    tiny,
    aspectMismatch,
    problem,
  };
}

/**
 * Inspect a batch of images with bounded concurrency. Caps at
 * `MAX_IMAGES_PER_PAGE` so a banner-heavy homepage doesn't blow up audit
 * runtime. Returns results in the same order as inputs.
 */
export async function inspectImageBatch(
  inputs: ImageInspectInput[],
  concurrency = 4
): Promise<ImageInspectResult[]> {
  const sliced = inputs.slice(0, MAX_IMAGES_PER_PAGE);
  const results: ImageInspectResult[] = new Array(sliced.length);
  let i = 0;
  async function worker() {
    while (i < sliced.length) {
      const idx = i++;
      results[idx] = await inspectImage(sliced[idx]);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  return results;
}
