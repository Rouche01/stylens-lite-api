import type { ClothingItem } from '../../../types';
import { reconcileClosetAppearance } from '../../../utils/closet_appearance';
import { getServiceLogger } from '../../../utils/loggerContext';
import { closetMatchProbeFromPrepared } from '../encode/probeEmbed';
import type { PreparedClosetCrop } from '../encode/cropEncoder';
import type { IdentityDecision } from '../decide/policy';
import { enqueueVectorRepair, extractionConfidence, failedItem, withIdentityProbe } from './helpers';
import type { OutfitIdentityWriteDeps, ProcessedOutfitItem } from './types';

export async function commitNewItem(
	deps: OutfitIdentityWriteDeps,
	params: {
		userId: string;
		imageKey: string;
		outfitId: string;
		item: ClothingItem;
		ignoreClosetItemIds?: readonly string[];
		replaceMatchId?: string;
	},
	prepared: PreparedClosetCrop,
	decision: Extract<IdentityDecision, { action: 'create' }>
): Promise<ProcessedOutfitItem> {
	return commitCreatedItem(deps, params, decision, {
		probeEmbed: closetMatchProbeFromPrepared(prepared),
		blurHash: prepared.crop_blur_hash,
		prepared,
	});
}

/**
 * D1 tile + outfit link without embed/Vectorize.
 * Used for unusable identity crops (e.g. brim-only hats) so they don't poison ANN/color.
 */
export async function commitUnindexedItem(
	deps: OutfitIdentityWriteDeps,
	params: {
		userId: string;
		imageKey: string;
		outfitId: string;
		item: ClothingItem;
	},
	decision: Extract<IdentityDecision, { action: 'create' }> = { action: 'create', reason: 'skip_query' }
): Promise<ProcessedOutfitItem> {
	return commitCreatedItem(deps, params, decision, {
		probeEmbed: null,
		blurHash: null,
		prepared: null,
	});
}

async function commitCreatedItem(
	deps: OutfitIdentityWriteDeps,
	params: {
		userId: string;
		imageKey: string;
		outfitId: string;
		item: ClothingItem;
	},
	decision: Extract<IdentityDecision, { action: 'create' }>,
	opts: {
		probeEmbed: ReturnType<typeof closetMatchProbeFromPrepared> | null;
		blurHash: string | null;
		prepared: PreparedClosetCrop | null;
	}
): Promise<ProcessedOutfitItem> {
	const closetItemId = crypto.randomUUID();
	const appearance = reconcileClosetAppearance({
		label: params.item.label,
		color: params.item.color,
		category: params.item.category,
		subcategory: params.item.subcategory,
		cropColor: opts.prepared?.crop_color ?? null,
	});
	const log = getServiceLogger('outfit_identity');
	// Hygiene ignore ≡ createGate junk — never persist a rescued display name as a tile.
	if (appearance.outcome === 'ignore') {
		log.warn('closet_item_ignored', {
			outfit_id: params.outfitId,
			reason: 'ignored_unusable_box',
			label: params.item.label,
			category: params.item.category,
			subcategory: params.item.subcategory,
			appearance_outcome: appearance.outcome,
		});
		return failedItem(params.item, 'ignored_unusable_box', decision.identityScore);
	}

	try {
		const closetItem = await deps.closet.createClosetItem({
			id: closetItemId,
			userId: params.userId,
			label: appearance.label,
			category: params.item.category,
			subcategory: params.item.subcategory,
			color: appearance.color,
			pattern: params.item.pattern,
			styleTags: params.item.style_tags || [],
			probeEmbed: opts.probeEmbed,
		});
		await deps.closet.linkClosetItemToOutfit({
			outfitId: params.outfitId,
			closetItemId: closetItem.id,
			boundingBox: params.item.bounding_box,
			confidence: extractionConfidence(params.item.confidence),
			blurHash: opts.blurHash,
		});
		if (opts.prepared) {
			await indexCommittedItem(deps, {
				userId: params.userId,
				closetItemId: closetItem.id,
				category: params.item.category,
				prepared: opts.prepared,
			});
		}
		log.info('outfit_identity_created', {
			outfit_id: params.outfitId,
			closet_item_id: closetItem.id,
			reason: decision.reason,
			identity_score: decision.identityScore ?? null,
			identity_cosine: decision.cosine ?? null,
			identity_color_distance: decision.colorDistance ?? null,
			candidate_closet_item_id: decision.neighborClosetItemId ?? null,
			indexed: Boolean(opts.prepared),
			label: appearance.label,
			extract_label: params.item.label,
			appearance_reconciled: appearance.reconciled,
			appearance_outcome: appearance.outcome,
		});
		if (appearance.reconciled) {
			log.info('closet_appearance_reconciled', {
				outfit_id: params.outfitId,
				closet_item_id: closetItem.id,
				extract_label: params.item.label,
				extract_color: params.item.color,
				label: appearance.label,
				color: appearance.color,
				appearance_outcome: appearance.outcome,
				surface: 'create',
			});
		}
		return withIdentityProbe(
			{
				...params.item,
				label: appearance.label,
				color: appearance.color,
				closet_item_id: closetItem.id,
				is_new_closet_item: true,
				identity_status: 'created',
				identity_reason: decision.reason,
				match_id: null,
				// Nearest declined neighbor (eval / calibration); null when no neighbor.
				candidate_closet_item_id: decision.neighborClosetItemId ?? null,
				identity_score: decision.identityScore ?? null,
				identity_cosine: decision.cosine ?? null,
				identity_color_distance: decision.colorDistance ?? null,
			},
			opts.prepared
		);
	} catch (err) {
		log.warn(
			'outfit_identity_d1_failed',
			{ closet_item_id: closetItemId, outfit_id: params.outfitId },
			err
		);
		return failedItem(params.item, 'd1_failed', decision.identityScore);
	}
}

/**
 * Best-effort index after D1 commit. Never rolls back D1.
 * - writer (outfit process under identity_inflight): upsert now, then enqueue confirmation
 * - enqueue (resolve-new HTTP): mark indexing and enqueue onto CLOSET_IDENTITY_QUEUE only
 */
export async function indexCommittedItem(
	deps: OutfitIdentityWriteDeps,
	params: {
		userId: string;
		closetItemId: string;
		category: string;
		prepared: PreparedClosetCrop;
		matchId?: string;
		mode?: 'writer' | 'enqueue';
	}
): Promise<void> {
	const mode = params.mode ?? 'writer';
	await deps.closet.setClosetIndexStatus(params.closetItemId, 'indexing', {
		incrementAttempts: true,
	});
	if (mode === 'writer') {
		try {
			await deps.identity.upsertPreparedCrop(params.prepared, {
				userId: params.userId,
				category: params.category,
				closetItemId: params.closetItemId,
			});
		} catch (err) {
			getServiceLogger('outfit_identity').warn(
				'outfit_identity_index_upsert_failed',
				{ closet_item_id: params.closetItemId },
				err
			);
		}
	}

	if (params.matchId) {
		await enqueueVectorRepair(deps, {
			kind: 'closet_vector_repair',
			closetItemId: params.closetItemId,
			matchId: params.matchId,
			userId: params.userId,
		});
		return;
	}
	await enqueueVectorRepair(deps, {
		kind: 'closet_vector_backfill',
		closetItemId: params.closetItemId,
	});
}
