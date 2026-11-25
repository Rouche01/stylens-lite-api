import type { ClosetDB } from '../../../db/closet';
import type { ClothingItem, OutfitExtractionResponse } from '../../../types';
import type { Logger } from '../../../utils/logger.utils';
import type { OutfitExtractionService } from '../../outfit_extraction.svc';
import type { CropEncoder } from '../encode/cropEncoder';
import type { IdentityProbeArtifact } from '../encode/probeEmbed';
import type { ClosetVectorBackfillJob, ClosetVectorRepairJob } from '../jobs/closetVectorRepair';
import type { ClosetCatalogNotifier } from '../notify/catalogBroadcast';
import type { IdentityCreateReason } from '../decide/policy';

export type OutfitIdentityExtractor = Pick<OutfitExtractionService, 'extractOutfitItems'>;
export type OutfitIdentityQueries = Pick<
	CropEncoder,
	'prepareClosetCrop' | 'queryPreparedCrop' | 'upsertPreparedCrop' | 'getVectorsByIds'
>;
export type OutfitIdentityStore = Pick<
	ClosetDB,
	| 'createOutfit'
	| 'getOutfitByUserImageKey'
	| 'setOutfitImageDimensionsIfMissing'
	| 'createClosetItem'
	| 'linkClosetItemToOutfit'
	| 'getLatestItemBlurHash'
	| 'createPendingMatch'
	| 'findClosetItemForPhotoCrop'
	| 'getClosetItemSummary'
	| 'getClosetItemFace'
	| 'tryAcquireIdentityLock'
	| 'releaseIdentityLock'
	| 'getMatchWithOutfit'
	| 'claimMatch'
	| 'updatePendingMatch'
	| 'touchMatchAsk'
	| 'setClosetIndexStatus'
	| 'stampVectorIndexedAt'
	| 'listPendingIndexClosetItemIdsForUser'
	| 'listRecentUnindexedProbes'
	| 'listRecentPendingMatchProbes'
	| 'listOutfitIdsForClosetItems'
	| 'listOutfitTileProbes'
>;

export type ClosetVectorRepairScheduler = {
	send(
		job: ClosetVectorRepairJob | ClosetVectorBackfillJob,
		options?: QueueSendOptions
	): Promise<unknown>;
};

export type ClosetMatchDigestScheduler = {
	schedule(userId: string): Promise<void>;
};

export type GarmentFacePackshotScheduler = {
	enqueue(job: {
		userId: string;
		closetItemId: string;
		imageKey: string;
		label: string;
		color?: string | null;
		category?: string | null;
		subcategory?: string | null;
		boundingBox: { x: number; y: number; width: number; height: number };
		sourceImageKey?: string;
	}): Promise<boolean>;
};

export type IdentityWait = {
	timeoutMs: number;
	pollMs: number;
	now: () => number;
	sleep: (ms: number) => Promise<void>;
};

export type OutfitIdentityWriteDeps = {
	identity: OutfitIdentityQueries;
	closet: OutfitIdentityStore;
	log: Logger;
	catalog?: ClosetCatalogNotifier;
	repairQueue?: ClosetVectorRepairScheduler;
	/** Display packshot for new/confirmed tiles — never while ask is pending. */
	garmentFacePackshot?: GarmentFacePackshotScheduler;
};

export type ResolveClosetMatchParams = {
	userId: string;
	matchId: string;
	decision: 'same' | 'new';
	signal?: AbortSignal;
};

export type ResolveClosetMatchResult = {
	decision: 'same' | 'new' | 'ask';
	match_id: string;
	closet_item_id: string | null;
	candidate_closet_item_id: string | null;
	identity_status: 'created' | 'ask' | 'failed';
	identity_reason: IdentityCreateReason | 'ask' | 'same' | 'outfit_prior';
	identity_score: number | null;
	/**
	 * Whether `flatlay_image_key` is already set. Fresh ask→new is almost always false
	 * (packshot is async) — clients can show a preparing tile for `closet_item_id`.
	 */
	packshot_ready: boolean | null;
};

export type ProcessOutfitImageParams = {
	userId: string;
	imageUrl: string;
	imageKey: string;
	signal?: AbortSignal;
	cachedExtraction?: OutfitExtractionResponse;
	onExtracted?: (extraction: OutfitExtractionResponse) => Promise<void>;
	/** Correlates enqueue → process logs. Minted at enqueue or HTTP extract entry. */
	identityRunId?: string;
};

export type ProcessedOutfitItem = ClothingItem & {
	closet_item_id: string | null;
	is_new_closet_item: boolean;
	identity_status: 'created' | 'ask' | 'failed';
	identity_reason: IdentityCreateReason | 'ask' | 'outfit_prior';
	match_id: string | null;
	candidate_closet_item_id: string | null;
	identity_score: number | null;
	/** Raw Vectorize / probe cosine before crop-color blend (eval diagnostics). */
	identity_cosine: number | null;
	/** Crop-color distance used in identityScore; null when color unavailable. */
	identity_color_distance: number | null;
	/**
	 * Embed + crop artifact for offline replay. Present when this item was embedded.
	 * HTTP extract strips this for non-admin clients (vectors are large / sensitive).
	 */
	identity_probe?: IdentityProbeArtifact | null;
};

export type ProcessOutfitImageResult = {
	outfit_id: string;
	image_key: string;
	extraction: OutfitExtractionResponse;
	items: ProcessedOutfitItem[];
};
