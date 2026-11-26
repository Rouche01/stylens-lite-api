/** Closet D1 types and probe/index helpers. */

/** committed → indexing → indexed | index_degraded (see identityStatus helpers). */
export type ClosetIndexStatus = 'committed' | 'indexing' | 'indexed' | 'index_degraded';

export interface ClosetItem {
	id: string;
	user_id: string;
	label: string;
	category: string;
	subcategory: string;
	color: string;
	pattern: string;
	style_tags: string[];
	created_at: number;
	updated_at: number;
	// Dynamic crop information from the best-confidence worn outfit
	original_image_url?: string;
	image_key?: string;
	bounding_box?: { x: number; y: number; width: number; height: number };
	/** Padded isolate crop aspect. Omitted when the source photo size is unknown. */
	tile_aspect_ratio?: number;
	/** 4×3 BlurHash of the latest garment crop. Omitted when not yet encoded. */
	blur_hash?: string;
	vector_id?: string | null;
	vector_indexed_at?: number | null;
	index_status?: ClosetIndexStatus | null;
	index_attempts?: number;
	/** R2 key for quality-gated SAM cutout face (optional). */
	cutout_image_key?: string | null;
	/** R2 key for generative packshot after confirm (optional). */
	flatlay_image_key?: string | null;
	/** Declared presentation source; prefer keys via resolveClosetFaceSource. */
	face_source?: 'crop' | 'cutout' | 'flatlay';
	face_updated_at?: number | null;
}

export interface Outfit {
	id: string;
	user_id: string;
	original_image_url: string;
	image_key: string;
	created_at: number;
	image_width: number | null;
	image_height: number | null;
}

export interface ClosetItemDetails extends ClosetItem {
	wear_count: number;
	wear_history: Array<{
		outfit_id: string;
		original_image_url: string;
		image_key: string;
		bounding_box: { x: number; y: number; width: number; height: number };
		confidence: string;
		worn_at: number;
		image_width: number | null;
		image_height: number | null;
	}>;
}

export type ClosetItemExtractSnapshot = {
	label: string;
	category: string;
	subcategory: string;
	color: string;
	pattern: string;
	styleTags: string[];
};

export type ClosetMatchProbeColor = {
	h: number;
	s: number;
	l: number;
};

export type ClosetMatchProbeEmbed = {
	encoder: string;
	dimensions: number;
	vector: number[];
	crop_color: ClosetMatchProbeColor | null;
	crop_blur_hash: string | null;
};

export type ClosetItemMatch = {
	id: string;
	user_id: string;
	outfit_id: string;
	candidate_closet_item_id: string;
	bounding_box: { x: number; y: number; width: number; height: number };
	confidence: string;
	extract_snapshot: ClosetItemExtractSnapshot;
	score: number;
	cosine: number | null;
	color_distance: number | null;
	band: 'ask';
	status: 'pending' | 'same' | 'new';
	created_at: number;
	resolved_at: number | null;
	resolved_closet_item_id: string | null;
	/** Null on list pending (column not selected). Hydrated on getMatchWithOutfit. */
	probe_embed: ClosetMatchProbeEmbed | null;
	/**
	 * Crop HSL for ask-sheet hygiene. List loads via `json_extract` (not the full probe vector).
	 * Prefer this over parsing `probe_embed` on GET pending.
	 */
	probe_crop_color: ClosetMatchProbeColor | null;
};

export type ClosetItemMatchWithOutfit = ClosetItemMatch & {
	outfit_image_key: string;
	outfit_original_image_url: string;
};

export type ClosetIdentityJobStatus = 'queued' | 'running' | 'done' | 'failed';

export type ClosetIdentityJobCounts = {
	queued: number;
	running: number;
	done: number;
	failed: number;
};

export type ClosetIdentityJobRow = {
	user_id: string;
	image_key: string;
	image_url: string;
	session_id: string | null;
	entry_id: string | null;
	source: string;
	status: ClosetIdentityJobStatus;
	outfit_id: string | null;
	extraction_json: string | null;
	created_at: number;
	updated_at: number;
};

export type ClosetIdentityProgressRow = {
	user_id: string;
	last_activity_at: number;
	last_started_at: number | null;
	last_settled_at: number | null;
};

/** Match columns for GET pending. Omits probe_embed vector (~10–20KB); keeps crop_color via json_extract. */
export const CLOSET_MATCH_LIST_COLUMNS = `
	m.id,
	m.user_id,
	m.outfit_id,
	m.candidate_closet_item_id,
	m.bounding_box,
	m.confidence,
	m.extract_snapshot,
	m.score,
	m.cosine,
	m.color_distance,
	m.band,
	m.status,
	m.created_at,
	m.resolved_at,
	m.resolved_closet_item_id,
	json_extract(m.probe_embed, '$.crop_color') as probe_crop_color_json
`;

/** Resolve path: list columns plus the cached probe blob. */
export const CLOSET_MATCH_GET_COLUMNS = `${CLOSET_MATCH_LIST_COLUMNS},
	m.probe_embed
`;

export function serializeClosetMatchProbeEmbed(probe: ClosetMatchProbeEmbed): string {
	return JSON.stringify({
		encoder: probe.encoder,
		dimensions: probe.dimensions,
		vector: probe.vector,
		crop_color: probe.crop_color,
		crop_blur_hash: probe.crop_blur_hash,
	});
}

export function parseClosetMatchProbeEmbed(raw: string | null | undefined): ClosetMatchProbeEmbed | null {
	if (raw == null || raw.trim() === '') return null;
	try {
		const parsed = JSON.parse(raw) as Partial<ClosetMatchProbeEmbed>;
		const encoder = typeof parsed.encoder === 'string' ? parsed.encoder.trim() : '';
		const dimensions = parsed.dimensions;
		if (!encoder || !Number.isInteger(dimensions) || (dimensions as number) <= 0) {
			return null;
		}
		if (!Array.isArray(parsed.vector) || parsed.vector.length !== dimensions) {
			return null;
		}
		if (!parsed.vector.every((value) => typeof value === 'number' && Number.isFinite(value))) {
			return null;
		}
		return {
			encoder,
			dimensions,
			vector: parsed.vector,
			crop_color: parseProbeColor(parsed.crop_color),
			crop_blur_hash: parseProbeBlurHash(parsed.crop_blur_hash),
		};
	} catch {
		return null;
	}
}

export function parseClosetIndexStatus(raw: string | null | undefined): ClosetIndexStatus | null {
	const value = raw?.trim();
	if (
		value === 'committed' ||
		value === 'indexing' ||
		value === 'indexed' ||
		value === 'index_degraded'
	) {
		return value;
	}
	return null;
}

export function identityJobsProcessing(counts: ClosetIdentityJobCounts): boolean {
	return counts.queued + counts.running > 0;
}

/**
 * Wait chrome stays up after jobs drain until `settled` (quiet window).
 * Without this, GET status returns processing:false mid-window and catch-up clears the chip.
 */
export function identityWaveOpen(
	progress: Pick<ClosetIdentityProgressRow, 'last_started_at' | 'last_settled_at'> | null | undefined
): boolean {
	const startedAt = progress?.last_started_at;
	if (startedAt == null) return false;
	const settledAt = progress?.last_settled_at;
	return settledAt == null || startedAt > settledAt;
}

/**
 * Client payload for GET /closet/identity/status and progress broadcasts.
 * Failed jobs alone do not keep processing on; an open wave (started, not settled) does.
 */
export function closetIdentityStatusPayload(
	counts: ClosetIdentityJobCounts,
	progress?: Pick<ClosetIdentityProgressRow, 'last_started_at' | 'last_settled_at'> | null
): {
	processing: boolean;
	queued: number;
	running: number;
	failed: number;
} {
	return {
		processing: identityJobsProcessing(counts) || identityWaveOpen(progress),
		queued: counts.queued,
		running: counts.running,
		failed: counts.failed,
	};
}

export type OutfitLinkedItem = {
	closet_item_id: string;
	label: string;
	color: string;
	category: string;
	subcategory: string;
	bounding_box: { x: number; y: number; width: number; height: number };
	confidence: string;
};

export function parseProbeColor(raw: ClosetMatchProbeEmbed['crop_color'] | unknown): ClosetMatchProbeColor | null {
	if (raw == null || typeof raw !== 'object') return null;
	const color = raw as Partial<ClosetMatchProbeColor>;
	if (![color.h, color.s, color.l].every((value) => typeof value === 'number' && Number.isFinite(value))) {
		return null;
	}
	return { h: color.h as number, s: color.s as number, l: color.l as number };
}

/** `json_extract` may return a JSON string or already-parsed object depending on the driver. */
export function parseProbeCropColorJson(raw: string | ClosetMatchProbeColor | null | undefined): ClosetMatchProbeColor | null {
	if (raw == null) return null;
	if (typeof raw === 'object') return parseProbeColor(raw);
	const trimmed = raw.trim();
	if (!trimmed) return null;
	try {
		return parseProbeColor(JSON.parse(trimmed) as unknown);
	} catch {
		return null;
	}
}

function parseProbeBlurHash(raw: unknown): string | null {
	if (typeof raw !== 'string') return null;
	const trimmed = raw.trim();
	return trimmed.length > 0 ? trimmed : null;
}
