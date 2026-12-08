import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/services/posthog.svc', () => ({
	createPostHogSink: vi.fn(() => ({ flush: vi.fn() })),
}));

vi.mock('../src/db/daily_style_nudge', () => ({
	createDailyStyleNudgeDB: vi.fn(),
}));

vi.mock('../src/services/push.svc', () => ({
	createPushService: vi.fn(),
}));

import { createDailyStyleNudgeDB } from '../src/db/daily_style_nudge';
import { createPostHogSink } from '../src/services/posthog.svc';
import { createPushService } from '../src/services/push.svc';
import { runDailyStyleNudgeJob } from '../src/jobs/daily_style_nudge';
import { createLogger, type LogContext, type LogSink } from '../src/utils/logger.utils';
import { runWithLogger } from '../src/utils/loggerContext';

describe('runDailyStyleNudgeJob', () => {
	it('no-ops when cron flag is disabled', async () => {
		const env = {
			ENV_NAME: 'dev',
			DAILY_STYLE_NUDGE_CRON_ENABLED: 'false',
			EMAIL_SEND_ALLOWLIST: '',
			GOSTYLENS_DB: {},
			FCM_SERVICE_ACCOUNT_JSON: 'dummy',
		} as unknown as Env;

		const result = await runDailyStyleNudgeJob(env, {} as ExecutionContext);
		expect(result).toEqual({
			timezones_checked: 0,
			timezones_in_window: 0,
			candidates: 0,
			eligible: 0,
			sent: 0,
			skipped: 0,
			failed: 0,
		});
		expect(createDailyStyleNudgeDB).not.toHaveBeenCalled();
	});

	it('sends and marks notified for morning-window candidates', async () => {
		const listDistinctPushTimezones = vi.fn().mockResolvedValue(['UTC']);
		const listCandidates = vi.fn().mockResolvedValue([
			{
				user_id: 'u1',
				email: 'a@test.com',
				timezone: 'UTC',
				last_notified_at: null,
				ignore_streak: 0,
				effective_ignore_streak: 0,
				latest_session_at: 1,
			},
		]);
		const markNotified = vi.fn().mockResolvedValue(undefined);
		vi.mocked(createDailyStyleNudgeDB).mockReturnValue({
			listDistinctPushTimezones,
			listCandidates,
			markNotified,
		} as never);

		const sendPushNotification = vi.fn().mockResolvedValue({
			tokensFound: 1,
			tokensSent: 1,
			tokensFailed: 0,
			staleTokensRemoved: 0,
		});
		vi.mocked(createPushService).mockReturnValue({ sendPushNotification } as never);

		const env = {
			ENV_NAME: 'staging',
			DAILY_STYLE_NUDGE_CRON_ENABLED: 'true',
			EMAIL_SEND_ALLOWLIST: '',
			GOSTYLENS_DB: {},
			FCM_SERVICE_ACCOUNT_JSON: '{}',
		} as unknown as Env;

		const nowMs = Date.UTC(2026, 8, 24, 10, 5, 0);
		const result = await runDailyStyleNudgeJob(env, {} as ExecutionContext, nowMs);

		expect(result.timezones_in_window).toBe(1);
		expect(result.sent).toBe(1);
		expect(sendPushNotification).toHaveBeenCalledWith(
			'u1',
			expect.any(String),
			expect.any(String),
			expect.objectContaining({ type: 'daily_style_nudge', link: 'gostylens://capture' })
		);
		expect(markNotified).toHaveBeenCalledWith({
			userId: 'u1',
			atMs: nowMs,
			ignoreStreak: 1,
		});
	});

	it('skips when no timezone is in the morning window', async () => {
		const listDistinctPushTimezones = vi.fn().mockResolvedValue(['UTC']);
		const listCandidates = vi.fn();
		vi.mocked(createDailyStyleNudgeDB).mockReturnValue({
			listDistinctPushTimezones,
			listCandidates,
			markNotified: vi.fn(),
		} as never);

		const env = {
			ENV_NAME: 'staging',
			DAILY_STYLE_NUDGE_CRON_ENABLED: 'true',
			EMAIL_SEND_ALLOWLIST: '',
			GOSTYLENS_DB: {},
			FCM_SERVICE_ACCOUNT_JSON: '{}',
		} as unknown as Env;

		// 14:00 UTC → outside 10–11
		const result = await runDailyStyleNudgeJob(
			env,
			{} as ExecutionContext,
			Date.UTC(2026, 8, 24, 14, 0, 0)
		);

		expect(result.timezones_checked).toBe(1);
		expect(result.timezones_in_window).toBe(0);
		expect(result.sent).toBe(0);
		expect(listCandidates).not.toHaveBeenCalled();
	});

	it('sends nothing in dev when EMAIL_SEND_ALLOWLIST is empty', async () => {
		const listDistinctPushTimezones = vi.fn().mockResolvedValue(['UTC']);
		const listCandidates = vi.fn();
		vi.mocked(createDailyStyleNudgeDB).mockReturnValue({
			listDistinctPushTimezones,
			listCandidates,
			markNotified: vi.fn(),
		} as never);

		const env = {
			ENV_NAME: 'dev',
			DAILY_STYLE_NUDGE_CRON_ENABLED: 'true',
			EMAIL_SEND_ALLOWLIST: '',
			GOSTYLENS_DB: {},
			FCM_SERVICE_ACCOUNT_JSON: '{}',
		} as unknown as Env;

		const result = await runDailyStyleNudgeJob(
			env,
			{} as ExecutionContext,
			Date.UTC(2026, 8, 24, 10, 0, 0)
		);

		expect(result.timezones_in_window).toBe(1);
		expect(result.eligible).toBe(0);
		expect(result.sent).toBe(0);
		expect(listCandidates).not.toHaveBeenCalled();
	});

	it('reuses ambient logger with job context without creating a duplicate PostHog sink', async () => {
		vi.mocked(createPostHogSink).mockClear();
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const entries: Array<{ message: string; attributes: LogContext }> = [];
		const sink: LogSink = {
			emitLog(_level, message, attributes) {
				entries.push({ message, attributes });
			},
			captureException: vi.fn(),
			flush: vi.fn(),
		};
		const root = createLogger({
			env: 'dev',
			sink,
			context: { handler: 'scheduled', cron: '0 * * * *' },
		});

		const listDistinctPushTimezones = vi.fn().mockResolvedValue(['UTC']);
		vi.mocked(createDailyStyleNudgeDB).mockReturnValue({
			listDistinctPushTimezones,
			listCandidates: vi.fn(),
			markNotified: vi.fn(),
		} as never);

		const env = {
			ENV_NAME: 'dev',
			DAILY_STYLE_NUDGE_CRON_ENABLED: 'true',
			EMAIL_SEND_ALLOWLIST: '',
			GOSTYLENS_DB: {},
			FCM_SERVICE_ACCOUNT_JSON: '{}',
		} as unknown as Env;

		await runWithLogger(root, () =>
			runDailyStyleNudgeJob(env, {} as ExecutionContext, Date.UTC(2026, 8, 24, 10, 0, 0))
		);

		expect(createPostHogSink).not.toHaveBeenCalled();
		expect(entries).toContainEqual(
			expect.objectContaining({
				message: 'daily_style_nudge_skipped',
				attributes: expect.objectContaining({
					handler: 'scheduled',
					cron: '0 * * * *',
					job: 'daily_style_nudge',
					reason: 'empty_allowlist_dev_only',
				}),
			})
		);
	});
});
