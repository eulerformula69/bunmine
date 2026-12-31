import { ankiRequest } from "../anki/anki-connect-client.js";
import type { AnkiMediaSnapshot } from "../anki/media-snapshot.js";
import { getNoteWord } from "../anki/note-fields.js";
import type { AnkiNoteInfo } from "../anki/notes.js";
import { abortableDelay } from "../core/async-work.js";
import { t } from "../core/translate.js";
import { escapeAnkiSearchValue } from "../highlighter/word-index-sync.js";
import { getJapaneseAnalysisSync, prefetchJapaneseAnalysis } from "../japanese/backend-analysis.js";
import { runExclusiveAnkiAcquire } from "./anki-acquire-lock.js";
import type { AnkiMediaController } from "./anki-actions.js";
import { findCandidateNote } from "./candidate-model.js";
import { fetchFragment } from "./fragment-api.js";

interface DirectCardOptions {
    signal: AbortSignal;
    retryNoteId?: number;
    waiting(): void;
    attaching(noteId: number): void;
}

// Yomitan owns note creation and dictionary fields. Never guess from the latest existing note.
export function attachFragmentCard(snapshot: AnkiMediaSnapshot, controller: AnkiMediaController, options: DirectCardOptions) {
    return runExclusiveAnkiAcquire(async () => {
        const { signal } = options;
        const word = snapshot.selectedWord!;
        const read = <T>(action: string, params: Record<string, unknown>) =>
            ankiRequest<T>(snapshot.ankiUrl, action, params, { retries: 0, timeoutMs: 5000 });
        const find = (query: string) => read<number[]>("findNotes", {query});
        const query = 'deck:"' + escapeAnkiSearchValue(snapshot.deckName) + '"';
        let id = options.retryNoteId;
        if (!id) {
            // added:1 finds recently added cards, including new siblings of OLD notes.
            // Exclude every existing note ID once; poll only the small recent set.
            const previous = await find("");
            signal.throwIfAborted();
            options.waiting();
            const deadline = Date.now() + 60_000;
            do {
                await abortableDelay(750, signal);
                const notes = await find("added:1");
                signal.throwIfAborted();
                id = findCandidateNote(previous, notes) ?? undefined;
            } while (!id && Date.now() < deadline);
            if (!id) throw new Error(t("fragCardTimeout"));
        }
        const noteId = id;
        const check = async () => {
            signal.throwIfAborted();
            const [inside, notes] = await Promise.all([
                find(query + " nid:" + noteId),
                read<AnkiNoteInfo[]>("notesInfo", {notes: [noteId]})
            ]);
            signal.throwIfAborted();
            if (!inside.includes(noteId)) throw new Error(t("fragCardDeck", {deck:snapshot.deckName}));
            const headword = getNoteWord(notes[0]).normalize("NFKC");
            if (!headword) throw new Error(t("candidateMismatch"));
            if (headword !== word.normalize("NFKC")) {
                await prefetchJapaneseAnalysis([word], () => !signal.aborted);
                const forms = getJapaneseAnalysisSync(word)?.spans.filter(s => s.start === 0 && s.end === word.length);
                if (!forms?.some(s => s.forms.some(f => f.key.normalize("NFKC") === headword))) {
                    throw new Error(t("candidateMismatch"));
                }
            }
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
