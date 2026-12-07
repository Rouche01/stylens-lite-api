import { AsyncLocalStorage } from 'node:async_hooks';
import { getOptionalLogger } from './loggerContext';

export type WaitUntil = (promise: Promise<unknown>) => void;

export type ScheduleBackgroundOptions = {
	waitUntil?: WaitUntil;
	taskName?: string;
};

const waitUntilStorage = new AsyncLocalStorage<WaitUntil>();
let reportingWaitUntilError = false;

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
export function scheduleBackground(
	promise: Promise<unknown>,
	waitUntilOrOpts?: WaitUntil | ScheduleBackgroundOptions
): void {
	const opts = typeof waitUntilOrOpts === 'function' ? { waitUntil: waitUntilOrOpts } : waitUntilOrOpts;
	const taskContext = opts?.taskName ? { task_name: opts.taskName } : undefined;

	const safePromise = promise.catch((err) => {
		getOptionalLogger()?.warn('background_task_failed', taskContext, err);
	});
	const schedule = opts?.waitUntil ?? waitUntilStorage.getStore();
	if (!schedule) return;
	try {
		schedule(safePromise);
	} catch (err) {
		// Ignore late ctx.waitUntil() after client disconnect or closed stream
		if (reportingWaitUntilError) return;
		reportingWaitUntilError = true;
		try {
			getOptionalLogger()?.warn('background_wait_until_failed', taskContext, err);
		} finally {
			reportingWaitUntilError = false;
		}
	}
}
