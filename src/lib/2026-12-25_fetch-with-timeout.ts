/**
 * fetch that gives up. On a weak field connection a request can hang with no
 * error at all, and uploads run one at a time, so one hung request would hold
 * up every upload behind it until the app is restarted.
 */

export const REQUEST_TIMEOUT_MS = 30_000;
/** Attachments are far larger than form data and need longer on a slow link. */
export const STORAGE_TIMEOUT_MS = 10 * 60_000;

export async function fetchWithTimeout(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = input instanceof Request ? input.url : String(input);
  const limit = url.includes('/storage/v1/') ? STORAGE_TIMEOUT_MS : REQUEST_TIMEOUT_MS;
  const timedOut = new Error(`Request timed out after ${limit / 1000} seconds`);

  // AbortSignal.timeout()/any() are missing on the oldest supported web views.
  const controller = new AbortController();
  const callerSignal = init?.signal;
  const abortForCaller = () => controller.abort(callerSignal?.reason);
  if (callerSignal?.aborted) abortForCaller();
  else callerSignal?.addEventListener('abort', abortForCaller, { once: true });

  // Not cleared on success: the body can stall after the headers arrive.
  // Aborting a response that has already been read does nothing.
  const timer = setTimeout(() => controller.abort(timedOut), limit);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } catch (error) {
    clearTimeout(timer);
    // Older engines report a plain AbortError instead of the abort reason.
    throw controller.signal.aborted && !callerSignal?.aborted ? timedOut : error;
  }
}
