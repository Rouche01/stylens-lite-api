/**
 * Type label fed into generative packshot prompts.
 * Footwear: prefer extract subcategory so a Samba crop labeled "black boots" does not
 * steer Nano Banana into inventing boots.
 * Accessories / apparel: strip color words so "black baseball cap" on olive pixels
 * does not repaint the packshot black.
 */

import { closetTypePhrase } from '../../utils/closet_appearance';

function normalize(value?: string | null): string {
	return (value || '').trim().toLowerCase();
}

const FOOTWEAR_SUBTYPES = new Set([
	'sneakers',
	'boots',
	'loafers',
	'heels',
	'flats',
	'sandals',
	'slippers',
	'socks',
]);

/** Strip silhouette-biasing footwear words from free-text labels. */
function stripFootwearStyleWords(label: string): string {
	return label
		.replace(/\b(chelsea|combat|chukka|ankle|knee-high|knee high)\b/gi, ' ')
		.replace(/\bboots?\b/gi, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

/**
 * Piece name for packshot prompts (and logging). Not a display rename of the closet item.
 * Type-only — never pass extract color words into Nano Banana's "photo of only this …".
 */
export function packshotTypeLabel(options: {
	label: string;
	category?: string | null;
	subcategory?: string | null;
}): string {
	const label = options.label.trim() || 'garment';
	const category = normalize(options.category);
	const subcategory = normalize(options.subcategory);

	if (category === 'footwear') {
		if (subcategory && FOOTWEAR_SUBTYPES.has(subcategory)) {
			return subcategory;
		}
		const cleaned = stripFootwearStyleWords(label);
		if (cleaned && cleaned.toLowerCase() !== 'black' && cleaned.toLowerCase() !== 'white') {
			return cleaned;
		}
		return 'shoe';
	}

	return closetTypePhrase({
		label,
		category: options.category,
		subcategory: options.subcategory,
	});
}

/**
 * Whether extract color should be passed as a Nano Banana hint.
 * Skip when the type label path already dropped color (always prefer pixels for accessories)
 * or when color is empty.
 */
export function packshotColorHint(options: {
	color?: string | null;
	category?: string | null;
}): string | null {
	const color = options.color?.trim() || '';
	if (!color) return null;
	const category = normalize(options.category);
	// Accessories: color hints are the main olive→black failure mode; reference pixels win.
	if (category === 'accessory') return null;
	return color;
}
