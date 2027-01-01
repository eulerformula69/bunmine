import { ApiResult,JobResponse,LibraryCoverSearchResponse,LibraryFolderDialogResponse,LibraryJobStatusResponse,LibraryMutationResponse,LibraryPlaybackResponse,LibrarySeriesDetailResponse,LibrarySeriesListResponse,LibrarySubtitlePlanResponse,LibrarySubtitleSearchResponse } from "../types/api.js";

import { apiJson } from "../core/api.js";

import { LibraryProgressPayload } from "../types/runtime-types.js";

export function renameSeries(id: string | number, title: string) {
    return apiJson<LibraryMutationResponse>(`/library/series/${encodeURIComponent(id)}/title`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title })
    });
}

export function libraryListSeries(): Promise<ApiResult<LibrarySeriesListResponse>> {
    return apiJson<LibrarySeriesListResponse>("/library/series");
}

export function libraryChooseFolder(initialPath = ""): Promise<ApiResult<LibraryFolderDialogResponse>> {
    return apiJson<LibraryFolderDialogResponse>("/library/dialog/folder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ initialPath })
    });
}

export function libraryStartJob(
    requestPath: string,
    requestOptions: RequestInit = {}
): Promise<ApiResult<JobResponse>> {
    return apiJson<JobResponse>(requestPath, requestOptions);
}

export function libraryGetJobStatus(jobId: string, signal?: AbortSignal): Promise<ApiResult<LibraryJobStatusResponse>> {
    return apiJson<LibraryJobStatusResponse>(`/library/jobs/${encodeURIComponent(jobId)}`, {signal});
}

export function libraryGetSeries(seriesId: string | number): Promise<ApiResult<LibrarySeriesDetailResponse>> {
    return apiJson<LibrarySeriesDetailResponse>(`/library/series/${encodeURIComponent(seriesId)}`);
}

export function libraryGetEpisodePlayback(episodeId: string | number): Promise<ApiResult<LibraryPlaybackResponse>> {
    return apiJson<LibraryPlaybackResponse>(`/library/episodes/${encodeURIComponent(episodeId)}/playback`);
}

export function libraryPostEpisodeProgress(
    episodeId: string | number,
    payload: Record<string, unknown>
): Promise<ApiResult<LibraryProgressPayload>> {
    return apiJson<LibraryProgressPayload>(`/library/episodes/${encodeURIComponent(episodeId)}/progress`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
    });
}

export function librarySetEpisodeCompleted(
    episodeId: string | number,
    completed: boolean
): Promise<ApiResult<LibraryMutationResponse>> {
    return apiJson<LibraryMutationResponse>(`/library/episodes/${encodeURIComponent(episodeId)}/completed`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ completed })
    });
}

export function librarySetEpisodeIgnored(episodeId: string | number, ignored: boolean): Promise<ApiResult<LibraryMutationResponse>> {
    return apiJson<LibraryMutationResponse>(`/library/episodes/${encodeURIComponent(episodeId)}/ignored`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ignored })
    });
}

export function libraryDeleteSeries(seriesId: string | number): Promise<ApiResult<LibraryMutationResponse>> {
    return apiJson<LibraryMutationResponse>(`/library/series/${encodeURIComponent(seriesId)}`, {
        method: "DELETE"
    });
}

export function libraryDeleteMissingEpisode(episodeId: string | number): Promise<ApiResult<LibraryMutationResponse>> {
    return apiJson<LibraryMutationResponse>(`/library/episodes/${encodeURIComponent(episodeId)}`, {
        method: "DELETE"
    });
}

export function libraryRelinkSeries(
    seriesId: string | number,
    payload: Record<string, unknown>
): Promise<ApiResult<LibraryMutationResponse>> {
    return apiJson<LibraryMutationResponse>(`/library/series/${encodeURIComponent(seriesId)}/relink`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
    });
}

export function librarySearchEpisodeSubtitles(
    episodeId: string | number,
    query: string
): Promise<ApiResult<LibrarySubtitleSearchResponse>> {
    return apiJson<LibrarySubtitleSearchResponse>(
        `/library/episodes/${encodeURIComponent(episodeId)}/subtitles/search?q=${encodeURIComponent(query)}`
    );
}

export function librarySelectEpisodeSubtitle(
    episodeId: string | number,
    payload: Record<string, unknown>,
    signal?: AbortSignal
): Promise<ApiResult<LibraryMutationResponse>> {
    return apiJson<LibraryMutationResponse>(`/library/episodes/${encodeURIComponent(episodeId)}/subtitles/select`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload), signal
    });
}

export function librarySelectSeriesSubtitles(seriesId: number, subtitleFileIds: number[]) {
    return apiJson<LibraryMutationResponse>(`/library/series/${seriesId}/subtitles/select`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subtitleFileIds })
    });
}

export function libraryAnalyzeSeriesSubtitles(
    seriesId: string | number,
    query: string
): Promise<ApiResult<LibrarySubtitlePlanResponse>> {
    return apiJson<LibrarySubtitlePlanResponse>(`/library/series/${encodeURIComponent(seriesId)}/subtitles/analyze`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query })
    });
}

export function libraryPlanEpisodeSubtitle(
    episodeId: string | number,
    query: string
): Promise<ApiResult<LibrarySubtitlePlanResponse>> {
    return apiJson<LibrarySubtitlePlanResponse>(`/library/episodes/${encodeURIComponent(episodeId)}/subtitles/plan`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query })
    });
}

export function refreshLibraryTitles() {
    return apiJson<{ updated: number; failed: number }>("/library/titles/refresh", { method: "POST" });
}

export function librarySearchSeriesCover(
    seriesId: string | number,
    query: string
): Promise<ApiResult<LibraryCoverSearchResponse>> {
    return apiJson<LibraryCoverSearchResponse>(
        `/library/series/${encodeURIComponent(seriesId)}/cover/search?q=${encodeURIComponent(query)}`
    );
}

export function librarySelectSeriesCover(
    seriesId: string | number,
    payload: Record<string, unknown>
): Promise<ApiResult<LibraryMutationResponse>> {
    return apiJson<LibraryMutationResponse>(`/library/series/${encodeURIComponent(seriesId)}/cover/select`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
    });
}
