import { latestDeckNote } from "./manual-card-update.js";
import { fetchNoteIdsByQuery } from "../anki/notes.js";
import type { AnkiMediaSnapshot } from "../anki/media-snapshot.js";
import { t } from "../core/translate.js";
import { escapeAnkiSearchValue } from "../highlighter/word-index-sync.js";
import { runExclusiveAnkiAcquire } from "./anki-acquire-lock.js";
import type { AnkiMediaController } from "./anki-actions.js";
import { fetchFragment } from "./fragment-api.js";

interface DirectCardOptions {
    signal: AbortSignal;
    retryNoteId?: number;
    attaching(noteId: number): void;
}

export function attachFragmentCard(snapshot: AnkiMediaSnapshot, controller: AnkiMediaController, options: DirectCardOptions) {
    return runExclusiveAnkiAcquire(async () => {
        const { signal } = options;
        const noteId = options.retryNoteId ?? await latestDeckNote(snapshot);
        signal.throwIfAborted();
        if (!noteId) throw new Error(t("manualCardDeckEmpty"));
        const query = 'deck:"' + escapeAnkiSearchValue(snapshot.deckName) + '" nid:' + noteId;
        const check = async () => {
            signal.throwIfAborted();
            const inside = await fetchNoteIdsByQuery(snapshot.ankiUrl, query);
            signal.throwIfAborted();
            if (!inside.includes(noteId)) throw new Error(t("fragCardDeck", { deck: snapshot.deckName }));
            const clip = await fetchFragment(snapshot.audioStart, snapshot.audioEnd, false, signal, snapshot.trackIndex);
            signal.throwIfAborted();
            if (clip.sourceVersion !== snapshot.sourceVersion || clip.chooseTrack) throw new Error(t("fragStale"));
        };
        await check();
        signal.throwIfAborted();
        options.attaching(noteId);
        await controller.updateNote(noteId, snapshot, check);
    });
}
