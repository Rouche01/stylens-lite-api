import { env } from 'cloudflare:workers';
import { error, RequestHandler } from 'itty-router';
import { createClosetDB, createUsersDB } from 'db';
import {
	backfillClosetAppearance,
	type AppearanceBackfillEnv,
} from 'services/identity/eval/backfillClosetAppearance';
import { EvalUserResetError } from 'services/identity/eval/resetEvalUser';
import { ApiRequest } from 'types';
import { logRouteError } from 'utils/error';
import { getLogger } from 'utils/loggerContext';

type Body = {
	userId?: string;
	/** Default true — preview changes only. */
	dryRun?: boolean;
};

/**
 * Re-hygienize display label/color for EVAL_USER_ID closet tiles.
 * POST /closet/eval/appearance-backfill
 * Header: x-admin-api-key
 * Body: { userId, dryRun? } — userId must equal EVAL_USER_ID
 * Apply (dryRun:false) requires CLOSET_APPEARANCE_BACKFILL_ENABLED=true.
 * No Vectorize rewrite.
 */
const backfillClosetAppearanceHandler: RequestHandler<ApiRequest> = async (request) => {
	try {
		const body = (await request.json()) as Body;
		const userId = body.userId?.trim();
		if (!userId) {
			return error(400, 'userId is required');
		}

		const user = await createUsersDB(env.GOSTYLENS_DB).getUserById(userId);
		if (!user) {
			return error(404, 'User not found');
		}

		const result = await backfillClosetAppearance({
			env: env as AppearanceBackfillEnv,
			closet: createClosetDB(env.GOSTYLENS_DB),
			userId,
			dryRun: body.dryRun !== false,
		});

		return new Response(JSON.stringify({ ok: true, ...result }), {
			headers: { 'Content-Type': 'application/json' },
			status: 200,
		});
	} catch (err) {
		if (err instanceof EvalUserResetError) {
			getLogger().warn('closet_appearance_backfill_rejected', {
				status: err.status,
				message: err.message,
			});
			return error(err.status, err.message);
		}
		logRouteError('closet_appearance_backfill_failed', err);
		if (err instanceof Error) {
			return error(400, err.message);
		}
		return error(500, 'Internal Server Error');
	}
};

export default backfillClosetAppearanceHandler;
