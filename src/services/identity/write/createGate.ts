import { ClothingItem, ExtractionConfidence } from '../../../types';
import { identityEmbedBox } from '../../../utils/bounding_box';
import { isJunkPeekExtractLabel } from '../../../utils/extract_box_hygiene';
import type { IdentityCreateReason } from '../decide/policy';

export type ClosetCreateIgnoreReason = Extract<
	IdentityCreateReason,
	'ignored_unusable_box' | 'ignored_low_confidence'
>;

/**
 * Create-side populate gate (independent of SAM face quality).
 * When ignore=true: no D1 tile, no Vectorize, no ask — outfit photo stays.
 *
 * Aligns with appearance hygiene: junk peek labels (`gray band`, hem/strip) are
 * `ignored_unusable_box` — same family as tiny boxes. Hygiene may rename kept rows
 * but must never rescue an ignored extract into a closet tile.
 */
export function closetCreateIgnoreReason(
	item: ClothingItem,
	opts: { extractItemCount: number }
): ClosetCreateIgnoreReason | null {
	// Hem-peek / band / strip labels — also dropped in extract sanitize; defense in depth here.
	if (isJunkPeekExtractLabel(item.label)) {
		return 'ignored_unusable_box';
	}

	const box = item.bounding_box;
	if (
		!box ||
		!identityEmbedBox(box, {
			category: item.category,
			subcategory: item.subcategory,
		})
	) {
		return 'ignored_unusable_box';
	}

	// Soft skip: low confidence is safe to ignore when other pieces exist on the outfit.
	// Sole extract still creates (skip_query / no ANN) so a single fuzzy piece isn't dropped.
	if (item.confidence === ExtractionConfidence.LOW && opts.extractItemCount > 1) {
		return 'ignored_low_confidence';
	}

	return null;
}
