import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger, type LogContext, type LogLevel, type LogSink } from '../src/utils/logger.utils';
import {
	enrichLogger,
	getLogger,
	getOptionalLogger,
	getServiceLogger,
	runWithLogger,
	withLogContext,
} from '../src/utils/loggerContext';
import { runWithExecutionContext, scheduleBackground } from '../src/utils/executionContext';

type CapturedLog = {
	level: LogLevel;
	message: string;
	attributes: LogContext;
};

function createTestSink() {
	const logs: CapturedLog[] = [];
	const sink: LogSink = {
		emitLog(level, message, attributes) {
			logs.push({ level, message, attributes });
		},
		captureException: vi.fn(),
		flush: vi.fn(),
	};
	return { sink, logs };
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe('loggerContext', () => {
	it('returns undefined for getOptionalLogger and a working fallback for getLogger outside an invocation', () => {
		const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

		expect(getOptionalLogger()).toBeUndefined();
		expect(() => enrichLogger({ auth_id: 'orphan' })).not.toThrow();

		getLogger('dev').info('outside_invocation_event', { foo: 'bar' });

		expect(logSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				level: 'info',
				message: 'outside_invocation_event',
				env: 'dev',
				foo: 'bar',
			})
		);
	});

	it('enrichLogger updates the active slot so downstream async work and PostHog distinctId inherit fields', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { sink, logs } = createTestSink();
		const root = createLogger({
			env: 'dev',
			sink,
			context: { request_id: 'req-1', path: '/style-analysis' },
		});

		await runWithLogger(root, async () => {
			expect(getOptionalLogger()).toBe(root);

			enrichLogger({ auth_id: 'auth-42', db_user_id: 'user-7' });
			await new Promise((r) => setTimeout(r, 5));

			getLogger().warn('downstream_warning', { step: 'handler' });
		});

		expect(getOptionalLogger()).toBeUndefined();
		expect(logs).toHaveLength(1);
		expect(logs[0]).toMatchObject({
			level: 'warn',
			message: 'downstream_warning',
			attributes: {
				request_id: 'req-1',
				path: '/style-analysis',
				auth_id: 'auth-42',
				db_user_id: 'user-7',
				posthogDistinctId: 'auth-42',
				step: 'handler',
			},
		});
	});

	it('withLogContext isolates concurrent Promise.all branches and restores the parent logger', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { sink, logs } = createTestSink();
		const root = createLogger({ env: 'dev', sink, context: { request_id: 'req-parent' } });

		await runWithLogger(root, async () => {
			await Promise.all([
				withLogContext({ identity_run_id: 'run-A', closet_item_id: 'item-1' }, async () => {
					await new Promise((r) => setTimeout(r, 15));
					getLogger().warn('branch_event', { branch: 'A' });
				}),
				withLogContext({ identity_run_id: 'run-B', closet_item_id: 'item-2' }, async () => {
					await new Promise((r) => setTimeout(r, 5));
					getLogger().warn('branch_event', { branch: 'B' });
				}),
			]);

			getLogger().warn('parent_after_branches');
		});

		const branchA = logs.find((entry) => entry.attributes.branch === 'A');
		const branchB = logs.find((entry) => entry.attributes.branch === 'B');
		const parent = logs.find((entry) => entry.message === 'parent_after_branches');

		expect(branchA?.attributes).toMatchObject({
			request_id: 'req-parent',
			identity_run_id: 'run-A',
			closet_item_id: 'item-1',
		});
		expect(branchB?.attributes).toMatchObject({
			request_id: 'req-parent',
			identity_run_id: 'run-B',
			closet_item_id: 'item-2',
		});
		expect(parent?.attributes.request_id).toBe('req-parent');
		expect(parent?.attributes.identity_run_id).toBeUndefined();
		expect(parent?.attributes.closet_item_id).toBeUndefined();
	});

	it('preserves scoped log context across post-return ReadableStream pumps and waitUntil background promises', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { sink, logs } = createTestSink();
		const root = createLogger({ env: 'dev', sink, context: { request_id: 'req-stream' } });
		const ctx = createExecutionContext();

		const stream = runWithExecutionContext(ctx, () =>
			runWithLogger(root, () => {
				enrichLogger({ auth_id: 'auth-stream' });
				return withLogContext({ session_id: 'sess-99' }, () => {
					return new ReadableStream<string>({
						start(controller) {
							controller.enqueue('chunk-1');
							scheduleBackground(
								(async () => {
									await new Promise((r) => setTimeout(r, 15));
									getLogger().warn('background_from_stream');
								})()
							);
							controller.close();
						},
					});
				});
			})
		);

		// Drain stream after runWithLogger/runWithExecutionContext have returned
		const reader = stream.getReader();
		const chunks: string[] = [];
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			chunks.push(value);
		}
		await waitOnExecutionContext(ctx);

		expect(chunks).toEqual(['chunk-1']);
		expect(logs).toHaveLength(1);
		expect(logs[0]?.attributes).toMatchObject({
			request_id: 'req-stream',
			auth_id: 'auth-stream',
			session_id: 'sess-99',
			posthogDistinctId: 'auth-stream',
		});
	});

	it('isolates concurrent runWithLogger invocations without cross-request leakage', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const sinkA = createTestSink();
		const sinkB = createTestSink();
		const logA = createLogger({ env: 'dev', sink: sinkA.sink, context: { request_id: 'req-A' } });
		const logB = createLogger({ env: 'dev', sink: sinkB.sink, context: { request_id: 'req-B' } });

		await Promise.all([
			runWithLogger(logA, async () => {
				enrichLogger({ auth_id: 'auth-A' });
				await new Promise((r) => setTimeout(r, 20));
				getLogger().warn('req_event');
			}),
			runWithLogger(logB, async () => {
				enrichLogger({ auth_id: 'auth-B' });
				await new Promise((r) => setTimeout(r, 5));
				getLogger().warn('req_event');
			}),
		]);

		expect(sinkA.logs).toHaveLength(1);
		expect(sinkA.logs[0]?.attributes).toMatchObject({ request_id: 'req-A', auth_id: 'auth-A' });
		expect(sinkB.logs).toHaveLength(1);
		expect(sinkB.logs[0]?.attributes).toMatchObject({ request_id: 'req-B', auth_id: 'auth-B' });
	});

	it('withLogContext works outside runWithLogger by creating an enriched fallback logger', () => {
		const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

		withLogContext({ job: 'standalone' }, () => {
			expect(getOptionalLogger()).toBeDefined();
			getLogger().info('standalone_job_event');
		});

		expect(getOptionalLogger()).toBeUndefined();
		expect(logSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				level: 'info',
				message: 'standalone_job_event',
				job: 'standalone',
			})
		);
	});

	it('getServiceLogger inherits ALS correlation fields without mutating the ambient slot for callees', () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { sink, logs } = createTestSink();
		const root = createLogger({ env: 'dev', sink, context: { request_id: 'req-svc' } });

		runWithLogger(root, () => {
			withLogContext({ identity_run_id: 'run-42' }, () => {
				const outerLog = getServiceLogger('garment_face', { face: 'packshot' });
				outerLog.warn('outer_service_event');

				// Downstream service gets its own service tag and never inherits outer layer-local fields.
				const innerLog = getServiceLogger('fal', { endpoint: 'fal-ai/nano-banana-2/edit' });
				innerLog.warn('inner_service_event');
			});
		});

		expect(logs).toHaveLength(2);
		expect(logs[0]?.attributes).toMatchObject({
			request_id: 'req-svc',
			identity_run_id: 'run-42',
			service: 'garment_face',
			face: 'packshot',
		});
		expect(logs[1]?.attributes).toMatchObject({
			request_id: 'req-svc',
			identity_run_id: 'run-42',
			service: 'fal',
			endpoint: 'fal-ai/nano-banana-2/edit',
		});
		expect(logs[1]?.attributes.face).toBeUndefined();
	});
});
