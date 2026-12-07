import { AsyncLocalStorage } from 'node:async_hooks';
import { env } from 'cloudflare:workers';
import { createLogger, type LogContext, type Logger } from './logger.utils';

type LoggerSlot = {
	current: Logger;
};

const loggerStorage = new AsyncLocalStorage<LoggerSlot>();

function resolveFallbackEnv(fallbackEnv?: Env['ENV_NAME']): Env['ENV_NAME'] {
	if (fallbackEnv) return fallbackEnv;
	try {
		return env?.ENV_NAME ?? 'dev';
	} catch {
		return 'dev';
	}
}

/**
 * Bind a fresh root logger slot for the current Worker invocation.
 * Wrap once at Worker entrypoints (`fetch`, `scheduled`, `queue`).
 */
export function runWithLogger<T>(logger: Logger, fn: () => T): T {
	return loggerStorage.run({ current: logger }, fn);
}

/**
 * Enrich the active invocation's logger in-place (sequential middlewares only, e.g. `authMiddleware`).
 * Do NOT call inside concurrent branches (`Promise.all`, queue loops, background tasks) — use `withLogContext`.
 */
export function enrichLogger(fields: LogContext): void {
	const slot = loggerStorage.getStore();
	if (!slot) return;
	slot.current = slot.current.child(fields);
}

/**
 * Run `fn` with an isolated child logger slot so concurrent branches and outer scopes never leak fields.
 */
export function withLogContext<T>(fields: LogContext, fn: () => T): T {
	const base = loggerStorage.getStore()?.current ?? createLogger({ env: resolveFallbackEnv() });
	return loggerStorage.run({ current: base.child(fields) }, fn);
}

/**
 * Returns the active invocation's logger, or `undefined` outside `runWithLogger` / `withLogContext`.
 */
export function getOptionalLogger(): Logger | undefined {
	return loggerStorage.getStore()?.current;
}

/**
 * Returns the active invocation's logger, or a sinkless fallback logger outside an invocation.
 */
export function getLogger(fallbackEnv?: Env['ENV_NAME']): Logger {
	return loggerStorage.getStore()?.current ?? createLogger({ env: resolveFallbackEnv(fallbackEnv) });
}

/**
 * Returns a layer-local child logger (`service` + optional fields) without mutating ALS.
 * Always call dynamically inside methods/functions rather than caching at construction time.
 */
export function getServiceLogger(service: string, context?: LogContext): Logger {
	return getLogger().child(context ? { service, ...context } : { service });
}
