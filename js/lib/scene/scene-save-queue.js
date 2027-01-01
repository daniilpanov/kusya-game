// Coalescing, serialized save scheduler for scene text.
export function createSceneSaveQueue({
    save,
    onSaved,
    onError,
    delay = 400,
    setTimer = setTimeout,
    clearTimer = clearTimeout,
}) {
    let timer = null;
    let pending = null;
    let running = null;

    const pump = async () => {
        if (running)
            return running;
        running = (async () => {
            while (pending) {
                const job = pending;
                pending = null;
                let outcome;
                try {
                    await save(job.key, job.text);
                    if (job.auto)
                        onSaved?.(job.key, job.text);
                    outcome = { ok: true };
                } catch (error) {
                    if (job.auto)
                        onError?.(error, job.key, job.text);
                    outcome = { ok: false, error };
                }
                job.resolve?.(outcome);
            }
        })().finally(() => { running = null; });
        return running;
    };

    const clearScheduled = () => {
        if (timer !== null) {
            clearTimer(timer);
            timer = null;
        }
    };

    return {
        schedule(key, text) {
            clearScheduled();
            pending = { key, text, auto: true };
            timer = setTimer(() => {
                timer = null;
                void pump();
            }, delay);
        },
        saveNow(key, text) {
            clearScheduled();
            return new Promise(resolve => {
                pending = { key, text, auto: false, resolve };
                void pump();
            });
        },
        cancel() {
            clearScheduled();
            pending = null;
        },
        isBusy() {
            return pending !== null || running !== null;
        },
    };
}
