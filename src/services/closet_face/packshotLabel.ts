/**
 * Thin packshot wrappers over closet appearance hygiene.
 * Type/color story must match D1 — do not add a second stripper here.
 */

import {
	appearanceColorHint,
	closetTypePhrase,
} from '../../utils/closet_appearance';

/**
 * Piece name for packshot prompts (and logging). Not a display rename of the closet item.
 * Type-only — never pass extract color words into Nano Banana's "photo of only this …".
 */
export function packshotTypeLabel(options: {
	label: string;
	category?: string | null;
	subcategory?: string | null;
}): string {
	return closetTypePhrase({
		label: options.label.trim() || 'garment',
		category: options.category,
		subcategory: options.subcategory,
	});
}

/**
 * Whether extract/D1 color should be passed as a Nano Banana hint.
 */
export function packshotColorHint(options: {
	color?: string | null;
	category?: string | null;
}): string | null {
	return appearanceColorHint(options);
}
