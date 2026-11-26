/**
 * Thin packshot wrappers over closet appearance hygiene.
 * Type/color story must match D1 — do not add a second stripper here.
 */

import {
	appearanceColorHint,
	closetTypePhrase,
	hygienizeClosetAppearance,
	type AppearanceColorSignature,
	type ClosetAppearance,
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

/**
 * Hygienize then derive packshot type/color hints — shared by face queue + preview.
 * Prefer D1 (or already-hygiened create payload) as `label`/`color` inputs.
 */
export function hygienizedPackshotHints(options: {
	label: string;
	color?: string | null;
	category?: string | null;
	subcategory?: string | null;
	cropColor?: AppearanceColorSignature | null;
}): {
	appearance: ClosetAppearance;
	typeLabel: string;
	colorHint: string | null;
} {
	const appearance = hygienizeClosetAppearance({
		label: options.label,
		color: options.color ?? '',
		category: options.category,
		subcategory: options.subcategory,
		cropColor: options.cropColor,
	});
	return {
		appearance,
		typeLabel: packshotTypeLabel({
			label: appearance.typeLabel,
			category: options.category,
			subcategory: options.subcategory,
		}),
		colorHint: packshotColorHint({
			color: appearance.color,
			category: options.category,
		}),
	};
}
