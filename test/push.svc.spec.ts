import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { isStaleFcmToken, PushService } from '../src/services/push.svc';
import type { PushTokensDB } from '../src/db';
import { createLogger } from '../src/utils/logger.utils';
import { runWithExecutionContext } from '../src/utils/executionContext';

describe('isStaleFcmToken', () => {
	it('treats UNREGISTERED FCM error code as stale', () => {
		expect(
			isStaleFcmToken({
				error: {
					status: 'NOT_FOUND',
					code: 404,
					message: 'Requested entity was not found.',
					details: [
						{
							'@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError',
							errorCode: 'UNREGISTERED',
						},
					],
				},
			})
		).toBe(true);
	});

	it('treats legacy not-found shapes as stale', () => {
		expect(
			isStaleFcmToken({
				error: {
					status: 'NOT_FOUND',
					code: 404,
					message: 'Requested entity was not found.',
				},
			})
		).toBe(true);

		expect(
			isStaleFcmToken({
				error: {
					message: 'registration token is not registered',
				},
			})
		).toBe(true);
	});

	it('does not treat other FCM failures as stale', () => {
		expect(
			isStaleFcmToken({
				error: {
					status: 'INVALID_ARGUMENT',
					code: 400,
					message: 'The registration token is not a valid FCM registration token',
					details: [
						{
							'@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError',
							errorCode: 'INVALID_ARGUMENT',
						},
					],
				},
			})
		).toBe(false);
	});
});

describe('PushService.sendPushNotificationInBackground', () => {
	it('schedules background send via ambient ExecutionContext', async () => {
		const pushTokensDB = { getTokensByUserId: vi.fn(async () => []) } as unknown as PushTokensDB;
		const svc = new PushService(pushTokensDB, undefined, createLogger({ env: 'dev' }));
		let completed = false;
		const sendSpy = vi.spyOn(svc, 'sendPushNotification').mockImplementation(async () => {
			await new Promise((r) => setTimeout(r, 15));
			completed = true;
			return { tokensFound: 0, tokensSent: 0, tokensFailed: 0, staleTokensRemoved: 0 };
		});

		const ctx = createExecutionContext();
		runWithExecutionContext(ctx, () => {
			svc.sendPushNotificationInBackground('user-1', 'Title', 'Body', { link: 'gostylens://session/s1' });
		});

		expect(completed).toBe(false);
		await waitOnExecutionContext(ctx);

		expect(completed).toBe(true);
		expect(sendSpy).toHaveBeenCalledOnce();
		expect(sendSpy).toHaveBeenCalledWith('user-1', 'Title', 'Body', { link: 'gostylens://session/s1' });
	});
});
