import { error, Router } from 'itty-router';
import { loggingMiddleware } from './middlewares/loggingMiddleware';
import styleAnalysisRouter from './routes/style_analysis';
import assetsRouter from './routes/assets';
import usersRouter from './routes/users';
import outfitsRouter from './routes/outfits';
import favouritesRouter from './routes/favourites';
import subscriptionsRouter from './routes/subscriptions';
import webhooksRouter from './routes/webhooks';
import closetRouter from './routes/closet';
import configRouter from './routes/config';
import emailRouter from './routes/email';
import { createLogger } from './utils/logger.utils';
import { runWithExecutionContext } from './utils/executionContext';
import { getLogger, runWithLogger } from './utils/loggerContext';
import { apiError } from './utils/error';
import { createPostHogSink, refreshPostHogFlagDefinitions } from './services/posthog.svc';
import { runActivationD0Job } from './jobs/activation_d0';
import { runDailyStyleNudgeJob } from './jobs/daily_style_nudge';
import { enqueueClosetVectorBackfillScan } from './services/identity/jobs/closetVectorRepair';
import { dispatchQueue } from './queues';
import type { ApiRequest } from './types';

const router = Router();

router.all('*', loggingMiddleware);

// Mount the style analysis router at the /style-analysis path
router.all('/style-analysis/*', styleAnalysisRouter.fetch);
router.all('/assets/*', assetsRouter.fetch);
router.all('/users/*', usersRouter.fetch); // Mount users router
router.all('/outfits/*', outfitsRouter.fetch);
router.all('/closet/*', closetRouter.fetch);
router.all('/favourites/*', favouritesRouter.fetch);
router.all('/subscriptions/*', subscriptionsRouter.fetch);
router.all('/webhooks/*', webhooksRouter.fetch);
router.all('/config/*', configRouter.fetch);
router.all('/email/*', emailRouter.fetch);

router.get('/', () => new Response('Style Analysis API is running'));

// Add a catch-all for unmatched routes
router.all('*', () => error(404));

export default {
	async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		const url = new URL(request.url);
		const requestId = request.headers.get('cf-ray') ?? crypto.randomUUID();
		const sessionId = request.headers.get('X-PostHog-Session-Id') ?? undefined;
		const sink = createPostHogSink(env);
		const log = createLogger({
			env: env.ENV_NAME,
			sink,
			context: {
				request_id: requestId,
				method: request.method,
				path: url.pathname,
				...(sessionId ? { sessionId } : {}),
			},
		});

		const apiRequest = request as ApiRequest;
		apiRequest.log = log;

		const response = await runWithExecutionContext(ctx, () =>
			runWithLogger(log, async () => {
				try {
					return await router.fetch(request, env, ctx);
				} catch (err) {
					getLogger().error('unhandled_request_error', { status: 500 }, err);
					return apiError(500, 'Internal Server Error');
				}
			})
		);

		sink?.flush(ctx);
		return response;
	},

	async scheduled(
		controller: ScheduledController,
		env: Env,
		ctx: ExecutionContext
	): Promise<void> {
		const sink = createPostHogSink(env);
		const log = createLogger({
			env: env.ENV_NAME,
			sink,
			context: {
				handler: 'scheduled',
				cron: controller.cron,
			},
		});

		try {
			await runWithExecutionContext(ctx, () =>
				runWithLogger(log, async () => {
					try {
						// Single lifecycle cron today; local probes may pass a different cron string.
						try {
							const refresh = await refreshPostHogFlagDefinitions(env);
							if (refresh.refreshed) {
								log.info('posthog_flag_definitions_refreshed');
							} else {
								log.debug('posthog_flag_definitions_refresh_skipped', {
									reason: refresh.reason,
									...refresh.checks,
								});
							}
						} catch (err) {
							log.warn('posthog_flag_definitions_refresh_failed', {}, err);
						}
						await enqueueClosetVectorBackfillScan(env.CLOSET_IDENTITY_QUEUE, log);
						await runActivationD0Job(env, ctx, log);
						await runDailyStyleNudgeJob(env, ctx, log);
					} catch (err) {
						getLogger().error('scheduled_handler_failed', { cron: controller.cron }, err);
						throw err;
					}
				})
			);
		} finally {
			sink?.flush(ctx);
		}
	},

	async queue(batch: MessageBatch, env: Env, ctx: ExecutionContext): Promise<void> {
		await dispatchQueue(batch, env, ctx);
	},
};
