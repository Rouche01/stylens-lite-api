import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { PostHog } from 'posthog-node';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isExpectedClientError, logRouteError } from '../src/utils/error';
import { createLogger, distinctIdFromLogContext, shouldExportLogToPostHog } from '../src/utils/logger.utils';
import { createPostHogSink } from '../src/services/posthog.svc';
import { runWithExecutionContext, scheduleBackground } from '../src/utils/executionContext';
import { runWithLogger, getLogger } from '../src/utils/loggerContext';

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('isExpectedClientError', () => {
	it('treats known business errors as expected', () => {
		expect(isExpectedClientError(new Error('FREE_LIMIT_REACHED'))).toBe(true);
		expect(isExpectedClientError(new Error('Session NOT_FOUND'))).toBe(true);
		expect(isExpectedClientError(new Error('IMAGE_UPLOAD_TIMEOUT'))).toBe(true);
	});

	it('treats ImageUploadTimeoutError by name as expected', () => {
		const err = new Error('Timeout waiting for images: foo');
		err.name = 'ImageUploadTimeoutError';
		expect(isExpectedClientError(err)).toBe(true);
	});

	it('treats unexpected failures as not expected', () => {
		expect(isExpectedClientError(new Error('D1_ERROR: database is locked'))).toBe(false);
		expect(isExpectedClientError('boom')).toBe(false);
	});
});

describe('distinctIdFromLogContext', () => {
	it('prefers auth_id over user_id', () => {
		expect(distinctIdFromLogContext({ auth_id: 'auth-1', user_id: 'db-1' })).toBe('auth-1');
	});

	it('falls back to anonymous', () => {
		expect(distinctIdFromLogContext({})).toBe('anonymous');
	});
});

describe('shouldExportLogToPostHog', () => {
	it('exports warn and error always', () => {
		expect(shouldExportLogToPostHog('warn', 'anything')).toBe(true);
		expect(shouldExportLogToPostHog('error', 'anything')).toBe(true);
	});

	it('exports allowlisted info messages only', () => {
		expect(shouldExportLogToPostHog('info', 'fcm_send_complete')).toBe(true);
		expect(shouldExportLogToPostHog('info', 'request_completed')).toBe(false);
		expect(shouldExportLogToPostHog('info', 'random_debug_line')).toBe(false);
	});

	it('does not export debug', () => {
		expect(shouldExportLogToPostHog('debug', 'fcm_send_complete')).toBe(false);
	});
});

describe('PostHog logger sink', () => {
	it('forwards allowlisted info to the sink but not other info lines', () => {
		const emitLog = vi.fn();
		const sink = {
			emitLog,
			captureException: vi.fn(),
			flush: vi.fn(),
		};
		const log = createLogger({ env: 'dev', sink });

		log.info('fcm_send_complete', { tokens_sent: 1 });
		log.info('request_completed', { status: 200 });

		expect(emitLog).toHaveBeenCalledOnce();
		expect(emitLog.mock.calls[0]?.[0]).toBe('info');
		expect(emitLog.mock.calls[0]?.[1]).toBe('fcm_send_complete');
	});

	it('delivers late logs emitted inside waitUntil tasks after sink.flush(ctx) has already run', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const otlpCalls: string[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: RequestInfo | URL) => {
				const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
				if (url.includes('/i/v1/logs')) {
					await new Promise((r) => setTimeout(r, 15));
					otlpCalls.push(url);
				}
				return new Response(JSON.stringify({ ok: true }), { status: 200 });
			})
		);

		const ctx = createExecutionContext();
		const sink = createPostHogSink({
			POSTHOG_PROJECT_TOKEN: 'phc_test_token',
			POSTHOG_HOST: 'https://us.i.posthog.com',
			ENV_NAME: 'dev',
		});
		expect(sink).not.toBeNull();
		const logger = createLogger({ env: 'dev', sink, context: { request_id: 'req-late' } });

		runWithExecutionContext(ctx, () =>
			runWithLogger(logger, () => {
				scheduleBackground(
					(async () => {
						await new Promise((r) => setTimeout(r, 20));
						getLogger().warn('late_background_warning');
					})()
				);
			})
		);

		// Simulate index.ts calling sink.flush(ctx) immediately when fetch returns
		sink!.flush(ctx);
		await waitOnExecutionContext(ctx);

		expect(otlpCalls).toHaveLength(1);
	});

	it('flushes the PostHog client instead of shutting it down so late exceptions still export', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }))
		);

		const flushSpy = vi.spyOn(PostHog.prototype, 'flush').mockResolvedValue(undefined);
		const shutdownSpy = vi.spyOn(PostHog.prototype, 'shutdown').mockResolvedValue(undefined);
		const captureSpy = vi
			.spyOn(PostHog.prototype, 'captureExceptionImmediate')
			.mockResolvedValue(undefined);

		const ctx = createExecutionContext();
		const sink = createPostHogSink({
			POSTHOG_PROJECT_TOKEN: 'phc_test_token',
			POSTHOG_HOST: 'https://us.i.posthog.com',
			ENV_NAME: 'dev',
		});
		expect(sink).not.toBeNull();
		const logger = createLogger({
			env: 'dev',
			sink,
			context: { request_id: 'req-late-exception', auth_id: 'auth-late' },
		});

		runWithExecutionContext(ctx, () =>
			runWithLogger(logger, () => {
				scheduleBackground(
					(async () => {
						await new Promise((r) => setTimeout(r, 20));
						getLogger().error('late_background_error', { step: 'after_flush' }, new Error('boom'));
					})()
				);
			})
		);

		sink!.flush(ctx);
		await waitOnExecutionContext(ctx);

		expect(flushSpy).toHaveBeenCalled();
		expect(shutdownSpy).not.toHaveBeenCalled();
		expect(captureSpy).toHaveBeenCalledOnce();
		expect(captureSpy.mock.calls[0]?.[1]).toBe('auth-late');
	});
});

describe('logRouteError', () => {
	it('warns for expected client errors and errors otherwise', () => {
		const warn = vi.fn();
		const error = vi.fn();
		const log = createLogger({ env: 'dev' });
		log.warn = warn;
		log.error = error;

		runWithLogger(log, () => {
			logRouteError('create_session_failed', new Error('FREE_LIMIT_REACHED'));
			logRouteError('create_session_failed', new Error('D1 exploded'));
		});

		expect(warn).toHaveBeenCalledOnce();
		expect(error).toHaveBeenCalledOnce();
	});
});
