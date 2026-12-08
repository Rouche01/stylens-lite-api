import { createClosetDB } from '../db';
import {
	runClosetIdentityJob,
	type ClosetIdentityQueueJob,
} from '../services/identity/jobs/closetIdentityJob';
import {
	isClosetIdentitySettleJob,
	runClosetIdentityProgress,
	type ClosetIdentitySettleJob,
} from '../services/identity/notify/progress';
import {
	isClosetVectorBackfillJob,
	isClosetVectorRepairJob,
	runClosetVectorRepair,
	type ClosetVectorBackfillJob,
	type ClosetVectorRepairJob,
} from '../services/identity/jobs/closetVectorRepair';
import { createOutfitIdentityService } from '../services/identity/outfitIdentity.svc';
import { persistIdentityRunArtifact } from '../services/identity/logging/runArtifact';
import { notifyClosetCatalogIfChanged } from '../services/identity/notify/catalogBroadcast';
import { enqueueGarmentFacesForCreatedItems } from '../services/closet_face/garmentFace.svc';
import { createRealtimeService } from '../services/realtime.svc';
import { getLogger } from '../utils/loggerContext';

export type ClosetIdentityQueueMessage =
	| ClosetIdentityQueueJob
	| ClosetIdentitySettleJob
	| ClosetVectorRepairJob
	| ClosetVectorBackfillJob;

export async function handleClosetIdentityQueue(
	batch: MessageBatch<ClosetIdentityQueueMessage>,
	env: Env
): Promise<void> {
	const log = getLogger();
	const closet = createClosetDB(env.GOSTYLENS_DB);
	const identity = createOutfitIdentityService(env);
	const realtime = createRealtimeService();

	for (const message of batch.messages) {
		if (isClosetIdentitySettleJob(message.body)) {
			await handleSettleMessage(message as Message<ClosetIdentitySettleJob>, closet, realtime);
			continue;
		}

		if (isClosetVectorRepairJob(message.body) || isClosetVectorBackfillJob(message.body)) {
			await handleVectorRepairMessage(
				message as Message<ClosetVectorRepairJob | ClosetVectorBackfillJob>,
				closet,
				identity,
				env.CLOSET_IDENTITY_QUEUE
			);
			continue;
		}

		// Remaining union member after settle/repair guards.
		const identityJob = message.body as ClosetIdentityQueueJob;

		const decision = await runClosetIdentityJob({
			job: identityJob,
			closet,
			process: (params) => identity.process(params),
			attempts: message.attempts,
			envName: env.ENV_NAME,
			onRunCompleted: (artifact) =>
				persistIdentityRunArtifact({
					envName: env.ENV_NAME,
					artifact,
				}),
			notifyCatalog: ({ userId, outfitId, items }) =>
				notifyClosetCatalogIfChanged({
					userId,
					outfitId,
					items,
					realtime,
				}),
			enqueueGarmentFaces: async (result) => {
				await enqueueGarmentFacesForCreatedItems(env, {
					userId: identityJob.userId,
					imageKey: result.image_key,
					items: result.items,
				});
			},
		});

		if (decision.action === 'retry') {
			message.retry({ delaySeconds: decision.delaySeconds });
		} else {
			message.ack();
		}

		const userId = identityJob.userId?.trim();
		if (!userId) continue;
		try {
			await runClosetIdentityProgress({
				userId,
				closet,
				realtime,
				queue: env.CLOSET_IDENTITY_QUEUE,
				scheduleOnRetry: true,
			});
		} catch (err) {
			log.warn('closet_identity_progress_sync_failed', { user_id: userId }, err);
		}
	}
}

async function handleVectorRepairMessage(
	message: Message<ClosetVectorRepairJob | ClosetVectorBackfillJob>,
	closet: ReturnType<typeof createClosetDB>,
	identity: ReturnType<typeof createOutfitIdentityService>,
	queue: Queue
): Promise<void> {
	try {
		const decision = await runClosetVectorRepair({
			job: message.body,
			closet,
			identity,
			attempts: message.attempts,
			queue,
			resumeClaimedNew: (match) =>
				identity.resolveMatch({
					userId: match.user_id,
					matchId: match.id,
					decision: 'new',
				}),
		});
		if (decision.action === 'retry') {
			message.retry({ delaySeconds: decision.delaySeconds });
			return;
		}
		message.ack();
	} catch (err) {
		getLogger().error(
			'closet_vector_repair_failed',
			{
				kind: message.body.kind,
				attempts: message.attempts,
			},
			err
		);
		if (message.attempts >= 3) {
			message.ack();
		} else {
			message.retry();
		}
	}
}

async function handleSettleMessage(
	message: Message<ClosetIdentitySettleJob>,
	closet: ReturnType<typeof createClosetDB>,
	realtime: ReturnType<typeof createRealtimeService>
): Promise<void> {
	const log = getLogger();
	const userId = message.body?.userId?.trim();
	if (!userId) {
		log.warn('closet_identity_settle_missing_user');
		message.ack();
		return;
	}

	try {
		const decision = await runClosetIdentityProgress({
			userId,
			closet,
			realtime,
			scheduleOnRetry: false,
		});
		if (decision.action === 'retry') {
			message.retry({ delaySeconds: decision.delaySeconds });
			return;
		}
		message.ack();
	} catch (err) {
		log.error('closet_identity_settle_failed', { user_id: userId, attempts: message.attempts }, err);
		if (message.attempts >= 3) {
			message.ack();
		} else {
			message.retry();
		}
	}
}
