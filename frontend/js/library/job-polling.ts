import { getApiErrorMessage } from "../core/api.js";
import { abortableDelay } from "../core/async-work.js";
import { libraryGetJobStatus } from "./library-api.js";
import { LibraryJobData } from "./library-types.js";

export async function pollLibraryJob(jobId: string, options: {
    failureMessage: string;
    failureMessageForJob?: (job: NonNullable<LibraryJobData["job"]>) => string | undefined;
    subscription?: string;
    interval?: number;
    timeoutMs?: number;
    signal?: AbortSignal;
    onProgress?: (progress: { processed: number; total: number | null }, job: NonNullable<LibraryJobData["job"]>) => void;
}, dependencies = {request: libraryGetJobStatus, wait: abortableDelay, now: Date.now}) {
    const controller = new AbortController();
    const timeoutMs = options.timeoutMs ?? 600000;
    const deadline = dependencies.now() + timeoutMs;
    const timeout = new Error("Operation timed out");
    const timer = setTimeout(() => controller.abort(timeout), timeoutMs);
    const abort = () => controller.abort(options.signal?.reason);
    options.signal?.addEventListener("abort", abort, {once: true});
    // Read-only POSTs must return the subscription even if the view already closed.
    const leave = () => controller.abort();
    if (options.subscription) window.addEventListener("pagehide", leave);
    if (options.signal?.aborted) abort();
    let finished = false;
    try {
        while (dependencies.now() < deadline) {
            controller.signal.throwIfAborted();
            const {response, data} = await dependencies.request(jobId, controller.signal);
            if (!response.ok || data.error) throw new Error(getApiErrorMessage(data, options.failureMessage));
            const job = data.job as LibraryJobData["job"];
            if (job?.progress && typeof job.progress.processed === "number") {
                const total = typeof job.progress.total === "number" ? job.progress.total : null;
                options.onProgress?.({ processed: job.progress.processed, total }, job);
            }
            finished = ["completed", "failed", "cancelled"].includes(job?.status ?? "");
            if (job?.status === "cancelled") throw new DOMException(options.failureMessage, "AbortError");
            if (job?.status === "completed") return job.result;
            if (job?.status === "failed") throw new Error(options.failureMessageForJob?.(job) || job.error || job.result?.error || options.failureMessage);
            await dependencies.wait(options.interval ?? 700, controller.signal);
        }
        throw timeout;
    } finally {
        clearTimeout(timer);
        window.removeEventListener("pagehide", leave);
        if (!finished && options.subscription) {
            const url = "/library/jobs/" + encodeURIComponent(jobId) + "/subscriptions/" + encodeURIComponent(options.subscription);
            void fetch(url, {method: "DELETE", keepalive: true}).catch(() => {
                // A disconnected server can no longer receive this release.
            });
        }
        options.signal?.removeEventListener("abort", abort);
    }
}
