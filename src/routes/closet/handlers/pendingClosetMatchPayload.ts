import type { ClosetItemDetails, ClosetItemMatchWithOutfit } from '../../../db/closet';
import {
	hygienizeClosetAppearance,
	type ClosetAppearanceOutcome,
} from '../../../utils/closet_appearance';

export type PendingClosetMatchClientPayload = {
	id: string;
	outfit_id: string;
	score: number;
	cosine: number | null;
	color_distance: number | null;
	created_at: number;
	probe: {
		/**
		 * Hygiened provisional name for *this crop* — use for “new item” / side-by-side
		 * compare only. Do **not** use as the primary “Same as …?” title.
		 */
		label: string;
		category: string;
		subcategory: string;
		/** Hygiened provisional color for this crop (new / compare framing). */
		color: string;
		pattern: string;
		/** Raw extract label (debug / calibration); not primary UI copy. */
		extract_label: string;
		/** Raw extract color (debug / calibration). */
		extract_color: string;
		appearance_outcome: ClosetAppearanceOutcome;
		image_key: string;
		bounding_box: ClosetItemMatchWithOutfit['bounding_box'];
		original_image_url?: string;
		isolated_image_url?: string;
	};
	candidate: {
		closet_item_id: string;
		/** Closet D1 display name — primary “Same as …?” copy. */
		label: string;
		category: string;
		subcategory: string;
		/** Closet D1 color — primary “Same as …?” color chip when shown. */
		color: string;
		bounding_box: ClosetItemDetails['bounding_box'];
		original_image_url?: string;
		isolated_image_url?: string;
	};
};

/** Flutter pending JSON. Never include probe_embed or the 1024-float vector. */
export function pendingClosetMatchClientPayload(
	match: ClosetItemMatchWithOutfit,
	params: {
		probeOriginalUrl?: string;
		probeIsolatedUrl?: string;
		candidateDetails: ClosetItemDetails | null;
		candidateOriginalUrl?: string;
		candidateIsolatedUrl?: string;
	}
): PendingClosetMatchClientPayload {
	const snapshot = match.extract_snapshot;
	const appearance = hygienizeClosetAppearance({
		label: snapshot.label,
		color: snapshot.color,
		category: snapshot.category,
		subcategory: snapshot.subcategory,
		cropColor: match.probe_crop_color ?? match.probe_embed?.crop_color ?? null,
	});

	return {
		id: match.id,
		outfit_id: match.outfit_id,
		score: match.score,
		cosine: match.cosine,
		color_distance: match.color_distance,
		created_at: match.created_at,
		probe: {
			label: appearance.label,
			category: snapshot.category,
			subcategory: snapshot.subcategory,
			color: appearance.color,
			pattern: snapshot.pattern,
			extract_label: snapshot.label,
			extract_color: snapshot.color,
			appearance_outcome: appearance.outcome,
			image_key: match.outfit_image_key,
			bounding_box: match.bounding_box,
			original_image_url: params.probeOriginalUrl,
			isolated_image_url: params.probeIsolatedUrl,
		},
		candidate: {
			closet_item_id: match.candidate_closet_item_id,
			label: params.candidateDetails?.label ?? appearance.label,
			category: params.candidateDetails?.category ?? snapshot.category,
			subcategory: params.candidateDetails?.subcategory ?? snapshot.subcategory,
			color: params.candidateDetails?.color ?? appearance.color,
			bounding_box: params.candidateDetails?.bounding_box,
			original_image_url: params.candidateOriginalUrl,
			isolated_image_url: params.candidateIsolatedUrl,
		},
	};
}
