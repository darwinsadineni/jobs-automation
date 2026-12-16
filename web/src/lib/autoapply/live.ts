/**
 * live.ts: what the auto-apply browser is doing right now (local fork addition).
 *
 * Draft/submit attach the page they are driving and report each step. The
 * review page's Live panel polls /api/autoapply/live for the step log and a
 * fresh screenshot of that page. Frames are captured only on request (when
 * someone is watching), at most every 400 ms, so an unwatched run costs nothing.
 */
import type { Page } from "playwright-core";

type LiveEvent = { t: string; msg: string; jobId?: string };
type LiveState = {
  page: Page | null;
  job: { id: string; company: string; title: string; phase: string } | null;
  log: LiveEvent[];
  frame: Buffer | null;
  frameAt: number;
  capturing: Promise<void> | null;
  human?: { since: string; message: string } | null; // waiting for the candidate to pass a human check
};

declare global {
  // eslint-disable-next-line no-var
  var __coAutoapplyLive: LiveState | undefined;
}
const S: LiveState = (globalThis.__coAutoapplyLive ??= { page: null, job: null, log: [], frame: null, frameAt: 0, capturing: null });

export function liveStep(msg: string, jobId?: string) {
  S.log.push({ t: new Date().toISOString(), msg, jobId });
  if (S.log.length > 300) S.log.splice(0, S.log.length - 300);
  if (S.job) S.job.phase = msg;
}

export function liveBegin(job: { id: string; company: string; title: string }, phase: string) {
  S.job = { ...job, phase };
  S.page = null;
  S.frame = null;
  liveStep(`${phase}: ${job.company} · ${job.title}`, job.id);
}

export function liveAttach(page: Page) {
  S.page = page;
}

export function liveEnd(msg?: string) {
  if (msg) liveStep(msg, S.job?.id);
  S.page = null;
  S.job = null;
}

export function liveStatus(since?: string) {
  const log = since ? S.log.filter((e) => e.t > since) : S.log.slice(-60);
  return { job: S.job, watching: !!S.page, log, human: S.human ?? null };
}

/** Set (or clear with null) the "waiting for you to pass a human check" notice. */
export function liveHuman(message: string | null) {
  S.human = message ? { since: new Date().toISOString(), message } : null;
}

/** Latest JPEG of the page being driven, or null when nothing is open. */
export async function liveFrame(): Promise<Buffer | null> {
  const page = S.page;
  if (!page || page.isClosed()) return S.frame;
  if (Date.now() - S.frameAt < 400 && S.frame) return S.frame;
  if (!S.capturing) {
    S.capturing = page
      .screenshot({ type: "jpeg", quality: 55, timeout: 3000, animations: "allow", caret: "initial" })
      .then((b) => {
        S.frame = b;
        S.frameAt = Date.now();
      })
      .catch(() => {})
      .finally(() => {
        S.capturing = null;
      });
  }
  await S.capturing;
  return S.frame;
}

export type LiveInput =
  | { action: "click"; x: number; y: number }
  | { action: "scroll"; dy: number }
  | { action: "type"; text: string }
  | { action: "key"; key: string };

const KEYS = new Set(["Enter", "Tab", "Backspace", "Delete", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown", "Shift+Tab", " "]);

/** Forward a click/scroll/keystroke from the UI's live view to the page being
 *  driven (x/y are fractions of the visible viewport). Returns false when no
 *  page is open. */
export async function liveInput(input: LiveInput): Promise<boolean> {
  const page = S.page;
  if (!page || page.isClosed()) return false;
  const vp = page.viewportSize() || { width: 1280, height: 900 };
  switch (input.action) {
    case "click": {
      const x = Math.max(0, Math.min(1, Number(input.x))) * vp.width;
      const y = Math.max(0, Math.min(1, Number(input.y))) * vp.height;
      await page.mouse.click(x, y);
      break;
    }
    case "scroll":
      await page.mouse.wheel(0, Math.max(-3000, Math.min(3000, Number(input.dy) || 0)));
      break;
    case "type":
      await page.keyboard.type(String(input.text ?? "").slice(0, 500));
      break;
    case "key":
      if (!KEYS.has(input.key)) return false;
      await page.keyboard.press(input.key === " " ? "Space" : input.key);
      break;
    default:
      return false;
  }
  S.frameAt = 0; // next frame request recaptures immediately
  return true;
}
