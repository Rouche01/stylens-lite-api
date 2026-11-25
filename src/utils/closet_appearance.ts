/**
 * Closet display appearance: type + pixel-grounded color.
 *
 * Canonical contract (Flutter + packshot): docs/outfit_identity_flow.md
 * “Appearance / label hygiene”. Fields:
 * - typeLabel — hygiened type phrase (not stored separately)
 * - color — hygiened primary color word → D1 `closet_items.color`
 * - label — display string (usually "{color} {typeLabel}") → D1 `closet_items.label`
 *
 * Single hygiene entrypoint: `hygienizeClosetAppearance` (alias `reconcileClosetAppearance`).
 * Stages: junk/over-specific rename → type normalize → color reconcile → compose label.
 * Packshot helpers must wrap this module — no second stripper.
 */

/** Same shape as identity crop HSL (avoid utils → services import). */
export type AppearanceColorSignature = {
	h: number;
	s: number;
	l: number;
};

const COLOR_WORD_RE =
	/\b(white|off[\s-]?white|cream|ivory|beige|tan|khaki|sand|silver|light[\s-]?gray|light[\s-]?grey|light[\s-]?blue|pale|champagne|ecru|black|navy|dark|charcoal|espresso|brown|burgundy|oxblood|maroon|forest|olive|ink|midnight|gray|grey|blue|green|red|pink|purple|yellow|orange|gold|camel|cognac|rust|sage|mint|teal|indigo|denim)\b/gi;

const DARK_EXTRACT_RE = /\b(black|charcoal|ebony|ink|midnight)\b/i;
const WHITE_EXTRACT_RE = /\b(white|off[\s-]?white|ivory|cream)\b/i;

/** Free-text “types” that are scrap / non-items — rename to subcategory, never invent a tile. */
const JUNK_TYPE_PHRASE_RE = /^(band|strip|hem|scrap|sliver|peek|edge|corner|fragment)$/i;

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

function isNearBlack(hsl: AppearanceColorSignature): boolean {
	return hsl.l < 0.22 && hsl.s < 0.18;
}

/** Mirrors identity `isDarkNeutral` — olive/sage stay out via saturation. */
function isDarkNeutral(hsl: AppearanceColorSignature): boolean {
	return hsl.l < 0.38 && hsl.s < 0.28;
}

function normalizeTaxonomy(value?: string | null): string {
	return (value || '').trim().toLowerCase();
}

/** Strip silhouette-biasing footwear words from free-text labels. */
export function stripFootwearStyleWords(label: string): string {
	return label
		.replace(/\b(chelsea|combat|chukka|ankle|knee-high|knee high)\b/gi, ' ')
		.replace(/\bboots?\b/gi, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

export type ClosetAppearanceInput = {
	label: string;
	color: string;
	category?: string | null;
	subcategory?: string | null;
	/** Florence/padded-crop HSL from identity probe — preferred when extract conflicts. */
	cropColor?: AppearanceColorSignature | null;
};

export type ClosetAppearance = {
	/** Display string for UI — usually "{color} {typeLabel}". Persisted as `closet_items.label`. */
	label: string;
	/** Hygiened primary color word. Persisted as `closet_items.color`. */
	color: string;
	/** True when color and/or label were corrected from crop pixels or type cleanup. */
	reconciled: boolean;
	/** Hygiened type phrase (not a D1 column yet). Packshot type prompts use this story. */
	typeLabel: string;
};

/** Strip color words from a free-text extract label → type phrase. */
export function stripColorWordsFromLabel(label: string): string {
	return label
		.replace(COLOR_WORD_RE, ' ')
		.replace(/[^a-zA-Z0-9+\s-]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

function subcategoryFallback(subcategory: string, category: string): string {
	if (subcategory) return subcategory.replace(/-/g, ' ');
	if (category) return category;
	return 'garment';
}

/**
 * Type phrase for prompts / display composition.
 * Prefers subcategory when the stripped label is empty, junk, or only noise.
 * Footwear: prefer known subcategory over boots-biased free-text (same as former packshot stripper).
 */
export function closetTypePhrase(options: {
	label: string;
	category?: string | null;
	subcategory?: string | null;
}): string {
	const category = normalizeTaxonomy(options.category);
	const subcategory = normalizeTaxonomy(options.subcategory);
	const stripped = stripColorWordsFromLabel(options.label);
	const lower = stripped.toLowerCase();

	if (category === 'footwear') {
		if (subcategory && FOOTWEAR_SUBTYPES.has(subcategory)) {
			return subcategory;
		}
		const cleaned = stripFootwearStyleWords(stripped);
		if (cleaned && cleaned.length >= 2 && !/^(a|an|the)$/i.test(cleaned)) {
			return cleaned;
		}
		return 'shoe';
	}

	if (category === 'accessory') {
		if (subcategory === 'hat') {
			if (/\b(baseball\s+)?cap\b/.test(lower) || /\bbaseball\b/.test(lower)) {
				return 'baseball cap';
			}
			if (/\bbeanie\b|\bhat\b/.test(lower)) return stripped || 'hat';
			return 'hat';
		}
		if (subcategory === 'bag') {
			return stripped && !/^(a|an|the)$/i.test(stripped) ? stripped : 'bag';
		}
	}

	// Junk / over-specific scrap phrases → taxonomy fallback (createGate still owns ignore).
	if (!stripped || JUNK_TYPE_PHRASE_RE.test(stripped) || /^(a|an|the)$/i.test(stripped)) {
		return subcategoryFallback(subcategory, category);
	}
	if (stripped.length >= 2) {
		return stripped;
	}
	return subcategoryFallback(subcategory, category);
}

/**
 * Map crop HSL → a short extract-style color word for UI / packshot hints.
 * Coarse buckets only — enough to stop "black" on olive/sage fabric.
 */
export function hslToPrimaryColorWord(hsl: AppearanceColorSignature): string {
	const { h, s, l } = hsl;
	if (l < 0.12) return 'black';
	if (l > 0.88 && s < 0.12) return 'white';
	if (s < 0.1) {
		if (l < 0.28) return 'charcoal';
		if (l < 0.45) return 'gray';
		if (l < 0.7) return 'light-gray';
		return 'white';
	}
	if (h < 20 || h >= 340) return l < 0.35 ? 'burgundy' : l > 0.7 ? 'pink' : 'red';
	if (h < 45) return l < 0.4 ? 'brown' : l > 0.65 ? 'tan' : 'orange';
	if (h < 70) return l > 0.55 ? 'tan' : 'khaki';
	if (h < 100) return l < 0.4 ? 'olive' : 'sage';
	if (h < 160) return l < 0.35 ? 'forest' : 'green';
	if (h < 200) return 'teal';
	if (h < 250) return l < 0.35 ? 'navy' : l > 0.65 ? 'light-blue' : 'blue';
	if (h < 290) return 'purple';
	return l > 0.65 ? 'pink' : 'burgundy';
}

/**
 * Extract color string conflicts with measured crop HSL (classic olive-as-black).
 */
export function extractColorConflictsWithCrop(
	extractColor: string | null | undefined,
	crop: AppearanceColorSignature
): boolean {
	const color = (extractColor || '').trim();
	if (!color) return false;

	if (DARK_EXTRACT_RE.test(color)) {
		if (isNearBlack(crop) || isDarkNeutral(crop)) return false;
		return true;
	}
	if (WHITE_EXTRACT_RE.test(color)) {
		if (crop.l > 0.55) return false;
		return true;
	}
	return false;
}

/**
 * Whether a hygiened color should be passed as a generative packshot hint.
 * Accessories: omit — reference pixels win (olive→black failure mode).
 */
export function appearanceColorHint(options: {
	color?: string | null;
	category?: string | null;
}): string | null {
	const color = options.color?.trim() || '';
	if (!color) return null;
	if (normalizeTaxonomy(options.category) === 'accessory') return null;
	return color;
}

/**
 * Single hygiene entrypoint for create / ask→new / packshot / preview / backfill.
 *
 * Ordered stages:
 * 1. Junk / over-specific type cleanup (rename via taxonomy; createGate still drops ignore rows)
 * 2. Type normalize (subcategory maps, strip color + footwear style bias)
 * 3. Color reconcile (crop HSL when extract conflicts)
 * 4. Compose display `label`
 */
export function hygienizeClosetAppearance(input: ClosetAppearanceInput): ClosetAppearance {
	const typeLabel = closetTypePhrase(input);
	const extractColor = (input.color || '').trim();
	const crop = input.cropColor;

	if (crop && extractColorConflictsWithCrop(extractColor, crop)) {
		const color = hslToPrimaryColorWord(crop);
		return {
			color,
			typeLabel,
			label: `${color} ${typeLabel}`.trim(),
			reconciled: true,
		};
	}

	const color = extractColor || (crop ? hslToPrimaryColorWord(crop) : '');
	const label = color ? `${color} ${typeLabel}`.trim() : typeLabel;
	const reconciled =
		label.toLowerCase() !== (input.label || '').trim().toLowerCase() ||
		color.toLowerCase() !== extractColor.toLowerCase();

	return { label, color, typeLabel, reconciled };
}

/** Alias used by create / ask→new — same as `hygienizeClosetAppearance`. */
export const reconcileClosetAppearance = hygienizeClosetAppearance;
