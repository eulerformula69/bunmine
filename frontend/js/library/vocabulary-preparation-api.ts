import { lt } from "./library-i18n.js";
import { libraryStartJob } from "./library-api.js";
import { pollLibraryJob } from "./job-polling.js";
import type { LibraryJobData } from "./library-types.js";
import { getApiErrorMessage } from "../core/api.js";

export type PreparationOperation = "report" | "refresh" | "simulate" | "preview" | "apply";

export async function runPreparationJob(seriesId: string | number, operation: PreparationOperation,
    payload: object, signal: AbortSignal, onProgress: NonNullable<Parameters<typeof pollLibraryJob>[1]["onProgress"]>) {
    const {response, data} = await libraryStartJob(`/library/series/${encodeURIComponent(seriesId)}/vocabulary-preparation/${operation}`, {
        method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(payload),
        signal: operation === "report" || operation === "simulate" ? undefined : signal,
    });
    const job = data.job as LibraryJobData["job"];
    if (!response.ok || !job?.id) throw new Error(getApiErrorMessage(data, lt("reportFailed")));
    const result = await pollLibraryJob(job.id, {subscription: job.subscription, failureMessage: lt("reportFailed"), signal, onProgress});
    return {job, result};
}
