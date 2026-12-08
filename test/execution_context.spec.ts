import { describe, it, expect, vi, afterEach } from 'vitest';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import {
	getWaitUntil,
	runWithExecutionContext,
	scheduleBackground,
} from '../src/utils/executionContext';
import { createLogger, type LogSink } from '../src/utils/logger.utils';
import { runWithLogger } from '../src/utils/loggerContext';

afterEach(() => {
	vi.restoreAllMocks();
});

describe('executionContext (AsyncLocalStorage)', () => {
	it('returns undefined and safely no-ops outside an invocation', () => {
		expect(getWaitUntil()).toBeUndefined();
		expect(() => scheduleBackground(Promise.resolve('ok'))).not.toThrow();
		expect(() => scheduleBackground(Promise.reject(new Error('boom')))).not.toThrow();
	});

	it('propagates waitUntil across awaits and nested background promises', async () => {
		const ctx = createExecutionContext();
		let innerDone = false;

		await runWithExecutionContext(ctx, async () => {
			await Promise.resolve();
			scheduleBackground(
				(async () => {
					await new Promise((r) => setTimeout(r, 10));
					scheduleBackground(
						(async () => {
							await new Promise((r) => setTimeout(r, 10));
							innerDone = true;
						})()
					);
				})()
			);
		});

		await waitOnExecutionContext(ctx);
		expect(innerDone).toBe(true);
	});

	it('preserves waitUntil inside an async ReadableStream pump after handler returns', async () => {
		const ctx = createExecutionContext();
		let streamBackgroundDone = false;

		const stream = runWithExecutionContext(ctx, () => {
			const { readable, writable } = new TransformStream();
			const writer = writable.getWriter();

			// Mirrors handleSSEStream: async pump starts inside the invocation, finishes later.
			(async () => {
				await new Promise((r) => setTimeout(r, 10));
				await writer.write(new TextEncoder().encode('chunk'));
				scheduleBackground(
					(async () => {
						await new Promise((r) => setTimeout(r, 15));
						streamBackgroundDone = true;
					})()
				);
				await writer.close();
			})();

			return readable;
		});

		// Consume stream outside runWithExecutionContext (like returning Response(stream)).
		const reader = stream.getReader();
		while (!(await reader.read()).done) {
			// drain
		}

		await waitOnExecutionContext(ctx);
		expect(streamBackgroundDone).toBe(true);
	});

	it('isolates concurrent invocations so requests never share waitUntil', async () => {
		const waitUntilA = vi.fn();
		const waitUntilB = vi.fn();

		await Promise.all([
			runWithExecutionContext({ waitUntil: waitUntilA }, async () => {
				await new Promise((r) => setTimeout(r, 15));
				scheduleBackground(Promise.resolve('a'));
			}),
			runWithExecutionContext({ waitUntil: waitUntilB }, async () => {
				await new Promise((r) => setTimeout(r, 5));
				scheduleBackground(Promise.resolve('b'));
			}),
		]);

		expect(waitUntilA).toHaveBeenCalledOnce();
		expect(waitUntilB).toHaveBeenCalledOnce();
		await expect(waitUntilA.mock.calls[0]![0]).resolves.toBe('a');
		await expect(waitUntilB.mock.calls[0]![0]).resolves.toBe('b');
	});

	it('catches late/throwing waitUntil and swallows rejected background promises', async () => {
		const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const throwingWaitUntil = vi.fn(() => {
			throw new Error('Cannot call waitUntil after request finished');
		});

		expect(() => {
			runWithExecutionContext({ waitUntil: throwingWaitUntil }, () => {
				scheduleBackground(Promise.reject(new Error('bg fail')));
			});
		}).not.toThrow();

		await new Promise((r) => setTimeout(r, 10));
		expect(throwingWaitUntil).toHaveBeenCalledOnce();
		// Stays silent when no logger is bound via runWithLogger
		expect(warnSpy).not.toHaveBeenCalled();
	});

	it('logs background_task_failed and background_wait_until_failed when a logger is bound', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const emitLog = vi.fn();
		const sink: LogSink = { emitLog, captureException: vi.fn(), flush: vi.fn() };
		const logger = createLogger({ env: 'dev', sink, context: { request_id: 'req-bg' } });

		const ctx = createExecutionContext();
		runWithExecutionContext(ctx, () =>
			runWithLogger(logger, () => {
				scheduleBackground(Promise.reject(new Error('task exploded')), { taskName: 'title_gen' });
			})
		);
		await waitOnExecutionContext(ctx);

		expect(emitLog).toHaveBeenCalledWith(
			'warn',
			'background_task_failed',
			expect.objectContaining({
				request_id: 'req-bg',
				task_name: 'title_gen',
				error_message: 'task exploded',
			})
		);

		emitLog.mockClear();
		const throwingWaitUntil = vi.fn(() => {
			throw new Error('waitUntil closed');
		});

		runWithExecutionContext({ waitUntil: throwingWaitUntil }, () =>
			runWithLogger(logger, () => {
				scheduleBackground(Promise.resolve('ok'), { taskName: 'tokenledger' });
			})
		);

		expect(emitLog).toHaveBeenCalledWith(
			'warn',
			'background_wait_until_failed',
			expect.objectContaining({
				request_id: 'req-bg',
				task_name: 'tokenledger',
				error_message: 'waitUntil closed',
			})
		);
	});

	it('prevents infinite recursion if a logger sink re-enters scheduleBackground on throwing waitUntil', () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const throwingWaitUntil = vi.fn(() => {
			throw new Error('waitUntil closed');
		});
		const emitLog = vi.fn(() => {
			// Simulate a buggy sink that calls scheduleBackground inside warn
			scheduleBackground(Promise.resolve('sink-work'));
		});
		const sink: LogSink = { emitLog, captureException: vi.fn(), flush: vi.fn() };
		const logger = createLogger({ env: 'dev', sink });

		expect(() => {
			runWithExecutionContext({ waitUntil: throwingWaitUntil }, () =>
				runWithLogger(logger, () => {
					scheduleBackground(Promise.resolve('outer-work'));
				})
			);
		}).not.toThrow();

		// Outer call warns once; re-entrant inner call does not recurse
		expect(emitLog).toHaveBeenCalledOnce();
		expect(throwingWaitUntil).toHaveBeenCalledTimes(2);
	});
});
