/**
 * Packshot studio backdrop — ≤2 locked swatches, contrast vs garment.
 * Dark garments → soft mint; light garments → soft charcoal (mint washes cream/white).
 */

/** Soft mint — readable behind black / navy / burgundy. */
export const PACKSHOT_BG_FOR_DARK_GARMENT = '#E8F0EE';

/** Soft charcoal — contrast for white / cream / light gray. */
export const PACKSHOT_BG_FOR_LIGHT_GARMENT = '#6B736E';

/** Mean luma at or above this (0–255 opaque) → clearly light fabric. */
export const PACKSHOT_LIGHT_GARMENT_MIN_LUMA = 140;

/**
 * Mean luma below this → clearly dark fabric (ignore mislabeled "white"/"beige").
 * Between this and {@link PACKSHOT_LIGHT_GARMENT_MIN_LUMA}: consult color label.
 */
export const PACKSHOT_DARK_GARMENT_MAX_LUMA = 100;

const LIGHT_COLOR_RE =
	/\b(white|off[\s-]?white|cream|ivory|beige|tan|khaki|sand|silver|light[\s-]?gray|light[\s-]?grey|light[\s-]?blue|pale|champagne|ecru)\b/i;
const DARK_COLOR_RE =
	/\b(black|navy|dark|charcoal|espresso|brown|burgundy|oxblood|maroon|forest|olive|ink|midnight)\b/i;

export type PackshotStudioBackground = {
	hex: string;
	/** Backdrop lightness (not garment). */
	backdrop: 'light' | 'dark';
	/** Single prompt sentence for Nano Banana (no hex — models paint codes into the image). */
	promptClause: string;
};

function colorFlags(color?: string | null): { light: boolean; dark: boolean } {
	const c = (color || '').trim();
	if (!c) return { light: false, dark: false };
	return { light: LIGHT_COLOR_RE.test(c), dark: DARK_COLOR_RE.test(c) };
}

/** Color-only light decision (no luma). Conflicting labels → dark-garment default. */
function isLightFromColorAlone(color?: string | null): boolean {
	const { light, dark } = colorFlags(color);
	if (light && dark) return false;
	if (light) return true;
	return false;
}

export function isLightGarmentForPackshotBg(options?: {
	color?: string | null;
	meanLuma?: number | null;
}): boolean {
	const luma = options?.meanLuma;
	const { light, dark } = colorFlags(options?.color);

	if (luma != null && Number.isFinite(luma)) {
		if (luma >= PACKSHOT_LIGHT_GARMENT_MIN_LUMA) return true;
		if (luma < PACKSHOT_DARK_GARMENT_MAX_LUMA) return false;
		// Mid-band (e.g. beige @ 139): trust a clear light label; else mint.
		if (light && !dark) return true;
		if (dark && !light) return false;
		return false;
	}

	return isLightFromColorAlone(options?.color);
}

/**
 * Pick one of two studio swatches from extract color and/or opaque mean luma.
 * Prefer mean luma when decisive; mid-band consults light color labels.
 * Default: dark garment → mint (most wardrobe items).
 */
export function resolvePackshotStudioBackground(options?: {
	color?: string | null;
	meanLuma?: number | null;
}): PackshotStudioBackground {
	if (isLightGarmentForPackshotBg(options)) {
		return {
			hex: PACKSHOT_BG_FOR_LIGHT_GARMENT,
			backdrop: 'dark',
			promptClause:
				'Lay the garment neatly on a solid seamless soft charcoal-gray studio backdrop — no floor/wall seam, no fabric texture, no matching-hue wash. Soft even studio lighting, slight natural shadow only. Do not render any text, labels, watermarks, hex codes, or UI chrome in the image.',
		};
	}
	return {
		hex: PACKSHOT_BG_FOR_DARK_GARMENT,
		backdrop: 'light',
		promptClause:
			'Lay the garment neatly on a solid seamless soft mint studio backdrop — no floor/wall seam, no fabric texture. Soft even studio lighting, slight natural shadow only. Do not render any text, labels, watermarks, hex codes, or UI chrome in the image.',
	};
}
