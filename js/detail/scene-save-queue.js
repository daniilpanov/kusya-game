// Coalescing, serialized save scheduler for scene text.
export function createSceneSaveQueue({
    save,
    beacon,
    onSaved,
    onError,
    delay = 1000,
    setTimer = setTimeout,
    clearTimer = clearTimeout,
}) {
    let timer = null;
    let pending = null;
    let running = null;
    let failed = false;

    const pump = async () => {
        if (running)
            return running;
        running = (async () => {
            while (pending) {
                const job = pending;
                pending = null;
                try {
                    await save(job.key, job.text);
                    failed = false;
                    onSaved?.(job.key, job.text);
                } catch (error) {
                    failed = true;
                    onError?.(error, job.key, job.text);
                }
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
            pending = { key, text };
            timer = setTimer(() => {
                timer = null;
                void pump();
            }, delay);
        },
        flush() {
            clearScheduled();
            return pump();
        },
        flushUnload() {
            clearScheduled();
            if (pending) {
                const job = pending;
                pending = null;
                if (beacon?.(job.key, job.text))
                    failed = false;
            }
            return !failed;
        },
        hasFailed() {
            return failed;
        },
        isBusy() {
            return pending !== null || running !== null;
        },
    };
}
