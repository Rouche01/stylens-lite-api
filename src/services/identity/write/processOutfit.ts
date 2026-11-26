import { createClosetDB } from '../../../db';
import { ClothingItem } from '../../../types';
import { Logger } from '../../../utils/logger.utils';
import { createOutfitExtractionService } from '../../outfit_extraction.svc';
import { createRealtimeService } from '../../realtime.svc';
import type { CropEncoder, PreparedClosetCrop, QueryClosetCropMatch } from '../encode/cropEncoder';
import { closetMatchProbeFromPrepared } from '../encode/probeEmbed';
import { identityRunChildContext } from '../logging/runLogging';
import {
	decideIdentityFromNeighbors,
	shouldQueryIdentity,
	type IdentityDecision,
} from '../decide/policy';
import {
	decideOutfitPriorAsk,
	isOutfitPriorRescueable,
	OUTFIT_PRIOR_HIT_MIN,
	selectPriorOutfitId,
	type OutfitPriorHit,
} from '../decide/outfitPrior';
import {
	SEARCHABLE_GATE_POLL_MS,
	SEARCHABLE_GATE_TIMEOUT_MS,
	awaitPriorCreatesSearchable,
} from '../decide/searchableGate';
import {
	UNINDEXED_PROBE_LIMIT,
	UNINDEXED_PROBE_MAX_AGE_MS,
	mergeIdentityNeighbors,
	scoreUnindexedProbes,
} from '../decide/unindexedFallback';
import { createClosetMatchDigestScheduler } from '../notify/digest';
import { createClosetCatalogNotifier, type ClosetCatalogNotifier } from '../notify/catalogBroadcast';
import { ClosetMatchResolvedError, IdentityBusyError } from './errors';
import { commitNewItem } from './commit';
import { closetCreateIgnoreReason } from './createGate';
import { sanitizeExtractedItems } from '../../../utils/extract_box_hygiene';
import { reconcileClosetAppearance } from '../../../utils/closet_appearance';
import {
	extractSnapshot,
	extractionConfidence,
	failedItem,
	isSqliteForeignKeyError,
	withIdentityProbe,
} from './helpers';
import { resolveClosetMatch } from './resolveMatch';
import { maybeEnqueueGarmentFacePackshot } from '../../closet_face';
import type {
	ClosetMatchDigestScheduler,
	ClosetVectorRepairScheduler,
	GarmentFacePackshotScheduler,
	IdentityWait,
	OutfitIdentityExtractor,
	OutfitIdentityQueries,
	OutfitIdentityStore,
	OutfitIdentityWriteDeps,
	ProcessOutfitImageParams,
	ProcessOutfitImageResult,
	ProcessedOutfitItem,
	ResolveClosetMatchParams,
	ResolveClosetMatchResult,
} from './types';

export type {
	ClosetMatchDigestScheduler,
	ClosetVectorRepairScheduler,
	GarmentFacePackshotScheduler,
	IdentityWait,
	OutfitIdentityExtractor,
	OutfitIdentityQueries,
	OutfitIdentityStore,
	ProcessOutfitImageParams,
	ProcessOutfitImageResult,
	ProcessedOutfitItem,
	ResolveClosetMatchParams,
	ResolveClosetMatchResult,
} from './types';

export { IdentityBusyError, ClosetMatchNotFoundError, ClosetMatchResolvedError } from './errors';

const DEFAULT_WAIT: IdentityWait = {
	timeoutMs: SEARCHABLE_GATE_TIMEOUT_MS,
	pollMs: SEARCHABLE_GATE_POLL_MS,
	now: Date.now,
	sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

const LOCK_RETRY_COUNT = 8;
const LOCK_RETRY_MS = 250;

export class OutfitIdentityProcessor {
	constructor(
		private extract: OutfitIdentityExtractor,
		private identity: OutfitIdentityQueries,
		private closet: OutfitIdentityStore,
		private log: Logger,
		private wait: IdentityWait = DEFAULT_WAIT,
		private digest?: ClosetMatchDigestScheduler,
		private catalog?: ClosetCatalogNotifier,
		private repairQueue?: ClosetVectorRepairScheduler,
		private garmentFacePackshot?: GarmentFacePackshotScheduler
	) {}

	async process(params: ProcessOutfitImageParams): Promise<ProcessOutfitImageResult | null> {
		const runLog = this.logForRun(params);
		let extracted = params.cachedExtraction;
		if (!extracted) {
			extracted =
				(await this.extract.extractOutfitItems({
					imageUrl: params.imageUrl,
					signal: params.signal,
				})) ?? undefined;
			if (extracted) {
				try {
					await params.onExtracted?.(extracted);
				} catch (err) {
					runLog.warn('outfit_identity_cache_extract_failed', { image_key: params.imageKey }, err);
				}
			}
		}
		if (!extracted) {
			return null;
		}

		// Always re-apply box hygiene (live extract already did; admin cachedExtraction may not).
		const hygieneItems = sanitizeExtractedItems(extracted.items);
		if (hygieneItems.length !== extracted.items.length) {
			runLog.info('outfit_identity_box_hygiene', {
				before_count: extracted.items.length,
				after_count: hygieneItems.length,
				dropped: extracted.items.length - hygieneItems.length,
			});
			extracted = {
				...extracted,
				items: hygieneItems,
				item_count: hygieneItems.length,
			};
		}

		const jobId = crypto.randomUUID();
		const acquired = await this.acquireLock(params.userId, jobId);
		if (!acquired) {
			throw new IdentityBusyError(params.userId);
		}

		try {
			const dims = extracted.image_dimensions;
			const outfit =
				(await this.closet.getOutfitByUserImageKey(params.userId, params.imageKey)) ??
				(await this.closet.createOutfit(params.userId, params.imageUrl, params.imageKey, dims));
			if (outfit.image_width == null || outfit.image_height == null) {
				await this.closet.setOutfitImageDimensionsIfMissing(outfit.id, dims.width, dims.height);
			}

			await awaitPriorCreatesSearchable({
				userId: params.userId,
				closet: this.closet,
				identity: this.identity,
				wait: this.wait,
				log: runLog,
			});

			const items: Array<ProcessedOutfitItem | null> = extracted.items.map(() => null);
			const deferredCreates: Array<{
				index: number;
				item: ClothingItem;
				prepared: PreparedClosetCrop;
				decision: Extract<IdentityDecision, { action: 'create' }>;
			}> = [];
			const priorHits: OutfitPriorHit[] = [];

			for (let index = 0; index < extracted.items.length; index++) {
				const item = extracted.items[index]!;
				const outcome = await this.processItem(
					{
						userId: params.userId,
						imageKey: params.imageKey,
						outfitId: outfit.id,
						item,
						extractItemCount: extracted.items.length,
						signal: params.signal,
					},
					runLog
				);
				if (outcome.kind === 'defer_create') {
					deferredCreates.push({
						index,
						item,
						prepared: outcome.prepared,
						decision: outcome.decision,
					});
					continue;
				}
				items[index] = outcome.item;
				if (
					outcome.item.identity_status === 'ask' &&
					outcome.item.candidate_closet_item_id &&
					(outcome.item.identity_score ?? 0) >= OUTFIT_PRIOR_HIT_MIN
				) {
					priorHits.push({
						candidateClosetItemId: outcome.item.candidate_closet_item_id,
						identityScore: outcome.item.identity_score ?? 0,
					});
				}
			}

			const priorOutfitId = await this.resolvePriorOutfitId(
				params.userId,
				outfit.id,
				priorHits,
				runLog
			);
			const priorProbes =
				priorOutfitId != null ? await this.closet.listOutfitTileProbes(priorOutfitId) : [];

			for (const deferred of deferredCreates) {
				let decision: IdentityDecision = deferred.decision;
				if (priorOutfitId && priorProbes.length > 0 && isOutfitPriorRescueable(deferred.decision)) {
					const priorAsk = decideOutfitPriorAsk({
						prepared: deferred.prepared,
						probes: priorProbes,
						category: deferred.item.category,
					});
					if (priorAsk) {
						runLog.info('outfit_identity_outfit_prior', {
							outfit_id: outfit.id,
							prior_outfit_id: priorOutfitId,
							label: deferred.item.label,
							candidate_closet_item_id: priorAsk.candidateClosetItemId,
							identity_score: priorAsk.identityScore,
						});
						decision = priorAsk;
					}
				}

				const itemParams = {
					userId: params.userId,
					imageKey: params.imageKey,
					outfitId: outfit.id,
					item: deferred.item,
					signal: params.signal,
				};
				if (decision.action === 'ask') {
					try {
						items[deferred.index] = await this.persistAsk(
							itemParams,
							decision,
							deferred.prepared,
							runLog
						);
					} catch (err) {
						if (isSqliteForeignKeyError(err)) {
							runLog.warn(
								'outfit_identity_ask_fk_fallback',
								{
									outfit_id: outfit.id,
									candidate_closet_item_id: decision.candidateClosetItemId,
									identity_score: decision.identityScore,
									label: deferred.item.label,
								},
								err
							);
							items[deferred.index] = await commitNewItem(
								this.writeDeps(runLog),
								itemParams,
								deferred.prepared,
								{
									action: 'create',
									reason: 'missing_candidate',
									identityScore: decision.identityScore,
									neighborClosetItemId: decision.candidateClosetItemId,
									cosine: decision.cosine,
									colorDistance: decision.colorDistance,
								}
							);
						} else {
							throw err;
						}
					}
				} else {
					items[deferred.index] = await commitNewItem(
						this.writeDeps(runLog),
						itemParams,
						deferred.prepared,
						decision
					);
				}
			}

			const finalized = items.map((item, index) => {
				if (item) return item;
				// Should not happen; keep a failed stub rather than crash the outfit.
				return failedItem(extracted.items[index]!, 'identity_error');
			});

			if (finalized.some((item) => item.identity_status === 'ask')) {
				await this.scheduleDigest(params.userId, runLog);
			}

			return {
				outfit_id: outfit.id,
				image_key: params.imageKey,
				extraction: extracted,
				items: finalized,
			};
		} finally {
			await this.closet.releaseIdentityLock(params.userId, jobId);
		}
	}

	/**
	 * Resolve a pending ask over HTTP.
	 * Never acquires identity_inflight / never throws IdentityBusyError.
	 * Prefer cached probe_embed; Replicate only if probe missing/stale.
	 * new = CAS + D1 + enqueue index; same = CAS + link.
	 */
	async resolveMatch(params: ResolveClosetMatchParams): Promise<ResolveClosetMatchResult> {
		return resolveClosetMatch(this.writeDeps(), params);
	}

	/** Child logger when `identityRunId` is set so process-scoped events inherit the correlation id. */
	private logForRun(params: ProcessOutfitImageParams): Logger {
		const identityRunId = params.identityRunId?.trim();
		if (!identityRunId) return this.log;
		return this.log.child(
			identityRunChildContext({
				identity_run_id: identityRunId,
				user_id: params.userId,
				image_key: params.imageKey,
			})
		);
	}

	private writeDeps(log: Logger = this.log): OutfitIdentityWriteDeps {
		return {
			identity: this.identity,
			closet: this.closet,
			log,
			catalog: this.catalog,
			repairQueue: this.repairQueue,
			garmentFacePackshot: this.garmentFacePackshot,
		};
	}

	private async acquireLock(userId: string, jobId: string): Promise<boolean> {
		for (let attempt = 0; attempt < LOCK_RETRY_COUNT; attempt++) {
			if (await this.closet.tryAcquireIdentityLock(userId, jobId)) {
				return true;
			}
			await this.wait.sleep(LOCK_RETRY_MS);
		}
		return false;
	}

	private async processItem(
		params: {
			userId: string;
			imageKey: string;
			outfitId: string;
			item: ClothingItem;
			/** Total extract items on this outfit (for low-confidence sole-item exception). */
			extractItemCount: number;
			signal?: AbortSignal;
		},
		log: Logger
	): Promise<
		| { kind: 'final'; item: ProcessedOutfitItem }
		| {
				kind: 'defer_create';
				prepared: PreparedClosetCrop;
				decision: Extract<IdentityDecision, { action: 'create' }>;
		  }
	> {
		const existing = await this.closet.findClosetItemForPhotoCrop(
			params.userId,
			params.imageKey,
			params.item.bounding_box,
			params.item.category
		);
		if (existing) {
			try {
				await this.closet.linkClosetItemToOutfit({
					outfitId: params.outfitId,
					closetItemId: existing.id,
					boundingBox: params.item.bounding_box,
					confidence: extractionConfidence(params.item.confidence),
					blurHash: await this.closet.getLatestItemBlurHash(existing.id),
				});
				log.info('outfit_identity_existing_crop', {
					outfit_id: params.outfitId,
					closet_item_id: existing.id,
					label: params.item.label,
				});
				return {
					kind: 'final',
					item: {
						...params.item,
						closet_item_id: existing.id,
						is_new_closet_item: false,
						identity_status: 'created',
						identity_reason: 'existing_crop',
						match_id: null,
						candidate_closet_item_id: null,
						identity_score: null,
						identity_cosine: null,
						identity_color_distance: null,
					},
				};
			} catch (err) {
				// Stale closet id after eval reset / concurrent wipe — fall through to embed+create.
				log.warn(
					'outfit_identity_existing_crop_failed',
					{
						outfit_id: params.outfitId,
						closet_item_id: existing.id,
						label: params.item.label,
						foreign_key: isSqliteForeignKeyError(err),
					},
					err
				);
			}
		}

		const ignoreReason = closetCreateIgnoreReason(params.item, {
			extractItemCount: params.extractItemCount,
		});
		if (ignoreReason) {
			const box = params.item.bounding_box;
			log.warn('closet_item_ignored', {
				outfit_id: params.outfitId,
				reason: ignoreReason,
				label: params.item.label,
				category: params.item.category,
				subcategory: params.item.subcategory,
				confidence: params.item.confidence,
				extract_item_count: params.extractItemCount,
				box_w: box?.width,
				box_h: box?.height,
				box_area: box ? box.width * box.height : undefined,
			});
			return {
				kind: 'final',
				item: failedItem(params.item, ignoreReason),
			};
		}

		const box = params.item.bounding_box!;

		let prepared: PreparedClosetCrop;
		try {
			prepared = await this.identity.prepareClosetCrop({
				imageKey: params.imageKey,
				boundingBox: box,
				category: params.item.category,
				subcategory: params.item.subcategory,
				signal: params.signal,
				log,
			});
		} catch (err) {
			log.warn(
				'outfit_identity_embed_failed',
				{
					image_key: params.imageKey,
					label: params.item.label,
					box_w: box.width,
					box_h: box.height,
					box_area: box.width * box.height,
				},
				err
			);
			log.warn('closet_item_ignored', {
				outfit_id: params.outfitId,
				reason: 'embed_failed',
				label: params.item.label,
				category: params.item.category,
			});
			return { kind: 'final', item: failedItem(params.item, 'embed_failed') };
		}

		const decision = await this.decideItem(params, prepared, log);
		if (decision.action === 'ask') {
			try {
				return {
					kind: 'final',
					item: await this.persistAsk(params, decision, prepared, log),
				};
			} catch (err) {
				// Orphan candidate after wipe / race — fall through to create.
				if (isSqliteForeignKeyError(err)) {
					log.warn(
						'outfit_identity_ask_fk_fallback',
						{
							outfit_id: params.outfitId,
							candidate_closet_item_id: decision.candidateClosetItemId,
							identity_score: decision.identityScore,
							label: params.item.label,
						},
						err
					);
					return {
						kind: 'defer_create',
						prepared,
						decision: {
							action: 'create',
							reason: 'missing_candidate',
							identityScore: decision.identityScore,
							neighborClosetItemId: decision.candidateClosetItemId,
							cosine: decision.cosine,
							colorDistance: decision.colorDistance,
						},
					};
				}
				throw err;
			}
		}

		// Defer only creates that outfit co-occurrence might rescue; commit the rest now
		// so later crops in this photo can still see them in ANN.
		if (isOutfitPriorRescueable(decision)) {
			return { kind: 'defer_create', prepared, decision };
		}
		return {
			kind: 'final',
			item: await commitNewItem(this.writeDeps(log), params, prepared, decision),
		};
	}

	private async resolvePriorOutfitId(
		userId: string,
		currentOutfitId: string,
		hits: readonly OutfitPriorHit[],
		log: Logger
	): Promise<string | null> {
		if (hits.length < 2) return null;
		try {
			const rows = await this.closet.listOutfitIdsForClosetItems(
				userId,
				hits.map((hit) => hit.candidateClosetItemId),
				currentOutfitId
			);
			const memberships = new Map<string, string[]>();
			for (const row of rows) {
				const list = memberships.get(row.closet_item_id) ?? [];
				list.push(row.outfit_id);
				memberships.set(row.closet_item_id, list);
			}
			const priorOutfitId = selectPriorOutfitId(hits, memberships);
			if (priorOutfitId) {
				log.info('outfit_identity_prior_detected', {
					outfit_id: currentOutfitId,
					prior_outfit_id: priorOutfitId,
					hit_count: hits.length,
				});
			}
			return priorOutfitId;
		} catch (err) {
			log.warn('outfit_identity_prior_lookup_failed', { outfit_id: currentOutfitId }, err);
			return null;
		}
	}

	private async decideItem(
		params: {
			userId: string;
			imageKey: string;
			item: ClothingItem;
		},
		prepared: PreparedClosetCrop,
		log: Logger
	): Promise<IdentityDecision> {
		if (!shouldQueryIdentity(params.item)) {
			return { action: 'create', reason: 'skip_query' };
		}
		const decideOpts = {
			category: params.item.category,
			subcategory: params.item.subcategory,
		};
		try {
			const queried = await this.identity.queryPreparedCrop(prepared, {
				imageKey: params.imageKey,
				boundingBox: params.item.bounding_box,
				userId: params.userId,
				category: params.item.category,
				log,
			});
			const localNeighbors = await this.scoreLocalUnindexed(
				params.userId,
				prepared,
				params.item.category,
				params.item.subcategory,
				log
			);
			const neighbors = mergeIdentityNeighbors(queried.neighbors, localNeighbors);
			return decideIdentityFromNeighbors(neighbors, decideOpts);
		} catch (err) {
			log.warn(
				'outfit_identity_query_failed',
				{
					image_key: params.imageKey,
					label: params.item.label,
					category: params.item.category,
				},
				err
			);
			// ANN down / lag: still score D1 unindexed + pending probes so we prefer ask
			// over a silent duplicate create.
			const localNeighbors = await this.scoreLocalUnindexed(
				params.userId,
				prepared,
				params.item.category,
				params.item.subcategory,
				log
			);
			if (localNeighbors.length > 0) {
				log.info('outfit_identity_query_local_fallback', {
					image_key: params.imageKey,
					label: params.item.label,
					local_neighbor_count: localNeighbors.length,
				});
				return decideIdentityFromNeighbors(localNeighbors, decideOpts);
			}
			return { action: 'create', reason: 'identity_error' };
		}
	}

	private async scoreLocalUnindexed(
		userId: string,
		prepared: PreparedClosetCrop,
		category: string,
		subcategory: string,
		log: Logger
	): Promise<QueryClosetCropMatch[]> {
		try {
			const probeOpts = { limit: UNINDEXED_PROBE_LIMIT, maxAgeMs: UNINDEXED_PROBE_MAX_AGE_MS };
			const [unindexed, pending] = await Promise.all([
				this.closet.listRecentUnindexedProbes(userId, probeOpts),
				this.closet.listRecentPendingMatchProbes(userId, probeOpts),
			]);
			const scoredUnindexed = scoreUnindexedProbes({
				prepared,
				probes: unindexed,
				category,
				subcategory,
			});
			const scoredPending = scoreUnindexedProbes({
				prepared,
				probes: pending,
				category,
				subcategory,
			});
			return mergeIdentityNeighbors(scoredUnindexed, scoredPending);
		} catch (err) {
			log.warn('outfit_identity_unindexed_fallback_failed', { user_id: userId }, err);
			return [];
		}
	}

	private async persistAsk(
		params: {
			userId: string;
			outfitId: string;
			item: ClothingItem;
			replaceMatchId?: string;
		},
		decision: Extract<IdentityDecision, { action: 'ask' }>,
		prepared: PreparedClosetCrop,
		log: Logger
	): Promise<ProcessedOutfitItem> {
		const probeEmbed = closetMatchProbeFromPrepared(prepared);
		let matchId = params.replaceMatchId;
		if (matchId) {
			const updated = await this.closet.updatePendingMatch(params.userId, matchId, {
				candidateClosetItemId: decision.candidateClosetItemId,
				score: decision.identityScore,
				cosine: decision.cosine,
				colorDistance: decision.colorDistance,
				probeEmbed,
			});
			if (!updated) {
				throw new ClosetMatchResolvedError(matchId, 'resolved');
			}
		} else {
			const match = await this.closet.createPendingMatch({
				userId: params.userId,
				outfitId: params.outfitId,
				candidateClosetItemId: decision.candidateClosetItemId,
				boundingBox: params.item.bounding_box,
				confidence: extractionConfidence(params.item.confidence),
				extractSnapshot: extractSnapshot(params.item),
				score: decision.identityScore,
				cosine: decision.cosine,
				colorDistance: decision.colorDistance,
				probeEmbed,
			});
			matchId = match.id;
		}

		try {
			await this.closet.touchMatchAsk(params.userId);
		} catch (err) {
			log.warn('closet_match_touch_ask_failed', { user_id: params.userId, match_id: matchId }, err);
		}

		const appearance = reconcileClosetAppearance({
			label: params.item.label,
			color: params.item.color,
			category: params.item.category,
			subcategory: params.item.subcategory,
			cropColor: prepared.crop_color,
		});
		const askReason = decision.reason === 'outfit_prior' ? 'outfit_prior' : 'ask';
		log.info('outfit_identity_ask', {
			outfit_id: params.outfitId,
			match_id: matchId,
			candidate_closet_item_id: decision.candidateClosetItemId,
			identity_score: decision.identityScore,
			cosine: decision.cosine,
			color_distance: decision.colorDistance,
			identity_reason: askReason,
			label: appearance.label,
			extract_label: params.item.label,
			appearance_outcome: appearance.outcome,
		});
		if (appearance.reconciled) {
			log.info('closet_appearance_reconciled', {
				outfit_id: params.outfitId,
				match_id: matchId,
				extract_label: params.item.label,
				extract_color: params.item.color,
				label: appearance.label,
				color: appearance.color,
				appearance_outcome: appearance.outcome,
				surface: 'ask_pending',
			});
		}
		return withIdentityProbe(
			{
				...params.item,
				label: appearance.label,
				color: appearance.color,
				closet_item_id: null,
				is_new_closet_item: false,
				identity_status: 'ask',
				identity_reason: askReason,
				match_id: matchId,
				candidate_closet_item_id: decision.candidateClosetItemId,
				identity_score: decision.identityScore,
				identity_cosine: decision.cosine,
				identity_color_distance: decision.colorDistance,
			},
			prepared
		);
	}

	private async scheduleDigest(userId: string, log: Logger = this.log): Promise<void> {
		if (!this.digest) return;
		try {
			await this.digest.schedule(userId);
		} catch (err) {
			log.warn('closet_match_digest_enqueue_failed', { user_id: userId }, err);
		}
	}
}

export function createOutfitIdentityWriter(
	envBindings: Env,
	log: Logger,
	encode: CropEncoder
): OutfitIdentityProcessor {
	const repairQueue: ClosetVectorRepairScheduler = {
		send: (job, options) => envBindings.CLOSET_IDENTITY_QUEUE.send(job, options),
	};
	const garmentFacePackshot: GarmentFacePackshotScheduler = {
		enqueue: (job) => maybeEnqueueGarmentFacePackshot(envBindings, job, log),
	};
	return new OutfitIdentityProcessor(
		createOutfitExtractionService(envBindings, log),
		encode,
		createClosetDB(envBindings.GOSTYLENS_DB),
		log,
		DEFAULT_WAIT,
		createClosetMatchDigestScheduler(envBindings, log),
		createClosetCatalogNotifier(createRealtimeService(), log),
		repairQueue,
		garmentFacePackshot
	);
}
