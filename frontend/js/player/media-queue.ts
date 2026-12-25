/** Keep each note update atomic from the player's point of view. */
export function createMediaQueue<T>() {
    const pending = new Map<string, Promise<T>>();
    let tail = Promise.resolve();
    const warn = (event: BeforeUnloadEvent) => {
        event.preventDefault();
        event.returnValue = true;
    };
    return (key: string, work: () => Promise<T>): Promise<T> => {
        const previous = pending.get(key);
        if (previous) return previous;
        if (!pending.size) window.addEventListener("beforeunload", warn);
        const result = tail.then(async () => window.navigator.locks
            ? await window.navigator.locks.request("bunmine-media-export", work)
            : await work()
        ).finally(() => {
            pending.delete(key);
            if (!pending.size) window.removeEventListener("beforeunload", warn);
        });
        pending.set(key, result);
        tail = result.then(() => {}, () => {});
        return result;
    };
}
