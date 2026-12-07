import { describe, it, expect, vi } from 'vitest';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import {
	getWaitUntil,
	runWithExecutionContext,
	scheduleBackground,
} from '../src/utils/executionContext';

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
		const throwingWaitUntil = vi.fn(() => {
			throw new Error('Cannot call waitUntil after request finished');
		});

		expect(() => {
			runWithExecutionContext({ waitUntil: throwingWaitUntil }, () => {
				scheduleBackground(Promise.reject(new Error('bg fail')));
			});
		}).not.toThrow();

		expect(throwingWaitUntil).toHaveBeenCalledOnce();
	});
});
