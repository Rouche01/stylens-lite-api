import { AsyncLocalStorage } from 'node:async_hooks';

export type WaitUntil = (promise: Promise<unknown>) => void;

const waitUntilStorage = new AsyncLocalStorage<WaitUntil>();

/**
 * Bind the current Worker invocation's waitUntil for all downstream async work.
 * Wrap once at Worker entrypoints (`fetch`, `scheduled`, `queue`).
 */
export function runWithExecutionContext<T>(
	ctx: Pick<ExecutionContext, 'waitUntil'>,
	fn: () => T
): T {
	return waitUntilStorage.run((promise) => ctx.waitUntil(promise), fn);
}

/** Never cache this across requests; read dynamically inside an active invocation. */
export function getWaitUntil(): WaitUntil | undefined {
	return waitUntilStorage.getStore();
}

/**
 * Schedule background work on the active invocation (or explicit test override).
 * Fail-open: catches late/invalid waitUntil errors and prevents unhandled rejections.
 */
export function scheduleBackground(promise: Promise<unknown>, waitUntil?: WaitUntil): void {
	// TODO(als-logger): log rejected background promises at warn once logger is invocation-scoped via ALS.
	const safePromise = promise.catch(() => {});
	const schedule = waitUntil ?? waitUntilStorage.getStore();
	if (!schedule) return;
	try {
		schedule(safePromise);
	} catch {
		// Ignore late ctx.waitUntil() after client disconnect or closed stream
		// TODO(als-logger): log background_wait_until_failed at warn once logger is invocation-scoped via ALS.
	}
}
