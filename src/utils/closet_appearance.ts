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
 * Stages: junk peek ignore → junk/over-specific rename → type normalize → color reconcile → compose label.
 * Packshot helpers must wrap this module — no second stripper.
 *
 * Ignore vs createGate: `outcome: 'ignore'` (junk peek labels) must not become tiles.
 * `closetCreateIgnoreReason` drops those rows; hygiene never rescues them by renaming into D1.
 */

import { isJunkPeekExtractLabel } from './extract_box_hygiene';

/** Same shape as identity crop HSL (avoid utils → services import). */
export type AppearanceColorSignature = {
	h: number;
	s: number;
	l: number;
};

/** Hygiene outcome aligned with createGate — ignore never rescues a dropped extract. */
export type ClosetAppearanceOutcome = 'keep' | 'rename' | 'ignore';

const COLOR_WORD_RE =
	/\b(white|off[\s-]?white|cream|ivory|beige|tan|khaki|sand|silver|light[\s-]?gray|light[\s-]?grey|light[\s-]?blue|pale|champagne|ecru|black|navy|dark|charcoal|espresso|brown|burgundy|oxblood|maroon|forest|olive|ink|midnight|gray|grey|blue|green|red|pink|purple|yellow|orange|gold|camel|cognac|rust|sage|mint|teal|indigo|denim)\b/gi;

const DARK_EXTRACT_RE = /\b(black|charcoal|ebony|ink|midnight)\b/i;
const WHITE_EXTRACT_RE = /\b(white|off[\s-]?white|ivory|cream)\b/i;
/**
 * Warm-family extract words that lighting can flip orange↔brown on footwear.
 * Do **not** include white/cream — warm indoor cast on white sneakers must not rename to brown.
 */
const WARM_FAMILY_EXTRACT_RE = /\b(brown|orange|tan)\b/i;

/** Mid warm hue band where dim lighting flips orange↔brown (approx Christmas sneakers). */
const WARM_MID_HUE_MIN = 20;
const WARM_MID_HUE_MAX = 45;
/** Max sat for “warm cast on white leather” vs real brown/orange material. */
const WARM_CAST_WHITE_MAX_S = 0.32;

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

/** Taxonomy slugs specific enough to prefer over vague / conflicting free-text. */
const SPECIFIC_SUBCATEGORIES = new Set([
	't-shirt',
	'shirt',
	'sweater',
	'hoodie',
	'sweatshirt',
	'tank-top',
	'polo',
	'crop-top',
	'jeans',
	'pants',
	'shorts',
	'skirt',
	'sweatpants',
	'leggings',
	'jacket',
	'coat',
	'blazer',
	'vest',
	'cardigan',
	'dress',
	'jumpsuit',
	'suit',
	'bag',
	'hat',
	...FOOTWEAR_SUBTYPES,
]);

/**
 * Free-text phrases that mean the same as the subcategory (collapse to taxonomy display).
 * Keys are subcategory slugs; values are normalized aliases (lowercase, single spaces).
 */
const SUBCATEGORY_ALIASES: Record<string, readonly string[]> = {
	't-shirt': ['tee', 't shirt', 'tshirt', 'top', 'tops'],
	shirt: ['button down', 'button-down', 'button up', 'button-up'],
	hoodie: ['hooded sweatshirt'],
	sweatshirt: ['crewneck'],
	'tank-top': ['tank', 'tanktop', 'sleeveless top'],
	'crop-top': ['crop', 'cropped top'],
	jeans: ['denim', 'denims', 'denim pants', 'denim trousers', 'trousers', 'pants'],
	pants: ['trousers', 'chinos', 'slacks'],
	shorts: ['short'],
	sweatpants: ['joggers', 'sweats'],
	leggings: ['tights'],
	jacket: ['coat'], // only when sub is jacket and free-text is bare "coat" — rare; coat sub keeps coat
	sneakers: ['sneaker', 'trainers', 'trainer', 'shoes', 'shoe', 'kicks'],
	boots: ['boot'],
	heels: ['heel', 'pumps'],
	flats: ['flat'],
	sandals: ['sandal'],
	slippers: ['slipper'],
	bag: ['purse', 'handbag', 'tote'],
	hat: ['cap', 'beanie'],
	dress: ['frock'],
	suit: ['suit set'],
};

/** Style / silhouette bias to strip before deciding (evidence: skinny jeans, graphic tee noise). */
const APPAREL_STYLE_WORD_RE =
	/\b(skinny|slim|straight|flared|bootcut|mom|boyfriend|ripped|distressed|graphic|oversized|vintage|basic|plain|relaxed|cropped|fitted|loose|baggy)\b/gi;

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

function normalizePhrase(value: string): string {
	return value
		.trim()
		.toLowerCase()
		.replace(/-/g, ' ')
		.replace(/\s+/g, ' ');
}

/** Taxonomy display — keep hyphenated compounds (`t-shirt`, `tank-top`) as in extract schema. */
function displaySubcategory(subcategory: string): string {
	return subcategory;
}

function subcategoryFallback(subcategory: string, category: string): string {
	if (subcategory && subcategory !== 'other') return displaySubcategory(subcategory);
	if (category) return category;
	return 'garment';
}

function isNoisePhrase(phrase: string): boolean {
	return !phrase || JUNK_TYPE_PHRASE_RE.test(phrase) || /^(a|an|the)$/i.test(phrase);
}

function stripApparelStyleWords(label: string): string {
	return label
		.replace(APPAREL_STYLE_WORD_RE, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

/** Strip silhouette-biasing footwear words from free-text labels. */
export function stripFootwearStyleWords(label: string): string {
	return label
		.replace(/\b(chelsea|combat|chukka|ankle|knee-high|knee high)\b/gi, ' ')
		.replace(/\bboots?\b/gi, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

function isSubcategoryAlias(subcategory: string, phrase: string): boolean {
	const normalized = normalizePhrase(phrase);
	if (!normalized) return true;
	const display = normalizePhrase(displaySubcategory(subcategory));
	if (normalized === display) return true;
	const aliases = SUBCATEGORY_ALIASES[subcategory];
	if (aliases?.some((alias) => normalized === alias)) return true;
	return false;
}

/** True when free-text is a material/detail refinement of the taxonomy (keep phrase). */
function phraseRefinesSubcategory(subcategory: string, phrase: string): boolean {
	const normalized = normalizePhrase(phrase);
	const root = normalizePhrase(displaySubcategory(subcategory));
	if (!normalized || !root) return false;
	if (normalized === root) return false;
	// "leather jacket", "baseball cap", "linen shirt"
	if (normalized.includes(root)) return true;
	// Multi-token hat refinements already handled upstream; jeans "indigo wash" without "jeans" → not refine
	return false;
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
	/**
	 * - `ignore` — junk peek label (band/strip/hem); createGate must drop; do not persist a tile
	 * - `rename` — kept item but display type/color/label changed from extract
	 * - `keep` — display matches extract closely enough
	 */
	outcome: ClosetAppearanceOutcome;
};

/** Strip color words from a free-text extract label → type phrase. */
export function stripColorWordsFromLabel(label: string): string {
	return label
		.replace(COLOR_WORD_RE, ' ')
		.replace(/[^a-zA-Z0-9+\s-]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

function footwearTypePhrase(subcategory: string, stripped: string): string {
	if (subcategory && FOOTWEAR_SUBTYPES.has(subcategory)) {
		return subcategory;
	}
	const cleaned = stripFootwearStyleWords(stripped);
	if (cleaned && cleaned.length >= 2 && !isNoisePhrase(cleaned)) {
		return cleaned;
	}
	return 'shoe';
}

function accessoryTypePhrase(subcategory: string, stripped: string): string {
	const lower = stripped.toLowerCase();
	if (subcategory === 'hat') {
		// Bare "cap" collapses to hat; only baseball-marked phrases become "baseball cap".
		if (/\bbaseball(\s+cap)?\b/.test(lower) || /\bbaseball\s+hat\b/.test(lower)) {
			return 'baseball cap';
		}
		if (/\bbeanie\b/.test(lower)) return stripped || 'hat';
		if (isNoisePhrase(stripped) || isSubcategoryAlias('hat', stripped)) return 'hat';
		if (phraseRefinesSubcategory('hat', stripped)) return stripped;
		return 'hat';
	}
	if (subcategory === 'bag') {
		if (isNoisePhrase(stripped) || isSubcategoryAlias('bag', stripped)) return 'bag';
		if (phraseRefinesSubcategory('bag', stripped) || (stripped && stripped.length >= 2)) {
			return stripped;
		}
		return 'bag';
	}
	if (isNoisePhrase(stripped)) return subcategoryFallback(subcategory, 'accessory');
	return stripped;
}

/**
 * Prefer taxonomy when free-text is empty, style-only, alias, or conflicts with a specific subcategory.
 * Keep free-text when it clearly refines the subcategory (e.g. "leather jacket").
 */
function apparelTypePhrase(category: string, subcategory: string, stripped: string): string {
	if (!subcategory || subcategory === 'other' || !SPECIFIC_SUBCATEGORIES.has(subcategory)) {
		if (isNoisePhrase(stripped)) return subcategoryFallback(subcategory, category);
		return stripped;
	}

	const display = displaySubcategory(subcategory);
	if (isNoisePhrase(stripped) || isSubcategoryAlias(subcategory, stripped)) {
		return display;
	}

	const withoutStyle = stripApparelStyleWords(stripped);
	if (isNoisePhrase(withoutStyle) || isSubcategoryAlias(subcategory, withoutStyle)) {
		return display;
	}

	if (phraseRefinesSubcategory(subcategory, withoutStyle) || phraseRefinesSubcategory(subcategory, stripped)) {
		// Prefer the style-stripped refinement when style words were only noise.
		return withoutStyle.length >= 2 ? withoutStyle : stripped;
	}

	// Free-text does not mention taxonomy root → prefer subcategory (boots-vs-sneakers class of bug).
	return display;
}

/**
 * Type phrase for prompts / display composition.
 * Prefers subcategory when the stripped label is empty, junk, alias, or conflicts.
 * Footwear / accessories / apparel share the same preference rules.
 */
export function closetTypePhrase(options: {
	label: string;
	category?: string | null;
	subcategory?: string | null;
}): string {
	const category = normalizeTaxonomy(options.category);
	const subcategory = normalizeTaxonomy(options.subcategory);
	const stripped = stripColorWordsFromLabel(options.label);

	if (category === 'footwear') {
		return footwearTypePhrase(subcategory, stripped);
	}
	if (category === 'accessory') {
		return accessoryTypePhrase(subcategory, stripped);
	}
	if (category === 'top' || category === 'bottom' || category === 'outerwear' || category === 'full-body') {
		return apparelTypePhrase(category, subcategory, stripped);
	}

	// Unknown category: junk → taxonomy; else stripped free-text.
	if (isNoisePhrase(stripped)) return subcategoryFallback(subcategory, category);
	if (stripped.length >= 2) return stripped;
	return subcategoryFallback(subcategory, category);
}

function isFootwearCategory(category?: string | null): boolean {
	return normalizeTaxonomy(category) === 'footwear';
}

/** Chromatic mid-warm crop — lighting can push L across the old orange/brown split. */
function isWarmMidBandCrop(hsl: AppearanceColorSignature): boolean {
	return hsl.s >= 0.1 && hsl.h >= WARM_MID_HUE_MIN && hsl.h < WARM_MID_HUE_MAX;
}

/**
 * White footwear under warm indoor light: mean crop HSL looks mid-warm (not near-white),
 * but sat stays moderate. Trust extract `white` — do not rename to brown via white-gate or soften.
 */
function isWarmCastWhiteFootwearCrop(
	crop: AppearanceColorSignature,
	category?: string | null
): boolean {
	if (!isFootwearCategory(category)) return false;
	if (!isWarmMidBandCrop(crop)) return false;
	if (crop.s >= WARM_CAST_WHITE_MAX_S) return false;
	return crop.l >= 0.28 && crop.l <= 0.72;
}

/**
 * Map crop HSL → a short extract-style color word for UI / packshot hints.
 * Coarse buckets only — enough to stop "black" on olive/sage fabric.
 *
 * Footwear: mid-warm band collapses to brown/tan (no orange) so dim vs bright first
 * photos do not freeze different display words forever on ask→same.
 */
export function hslToPrimaryColorWord(
	hsl: AppearanceColorSignature,
	options?: { category?: string | null }
): string {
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
	if (h < WARM_MID_HUE_MAX) {
		// Footwear soften: h∈[20,45) → tan (light) / brown (else). Apparel keeps vivid orange.
		if (isFootwearCategory(options?.category) && h >= WARM_MID_HUE_MIN) {
			return l > 0.65 ? 'tan' : 'brown';
		}
		return l < 0.4 ? 'brown' : l > 0.65 ? 'tan' : 'orange';
	}
	if (h < 70) return l > 0.55 ? 'tan' : 'khaki';
	if (h < 100) return l < 0.4 ? 'olive' : 'sage';
	if (h < 160) return l < 0.35 ? 'forest' : 'green';
	if (h < 200) return 'teal';
	if (h < 250) return l < 0.35 ? 'navy' : l > 0.65 ? 'light-blue' : 'blue';
	if (h < 290) return 'purple';
	return l > 0.65 ? 'pink' : 'burgundy';
}

function extractWarmFamilyConflictsWithCrop(
	extractColor: string,
	crop: AppearanceColorSignature,
	category?: string | null
): boolean {
	if (!isFootwearCategory(category)) return false;
	if (!WARM_FAMILY_EXTRACT_RE.test(extractColor)) return false;
	if (!isWarmMidBandCrop(crop)) return false;
	const softened = hslToPrimaryColorWord(crop, { category });
	// Prefer crop when extract does not already match the stable family word.
	return !new RegExp(`\\b${softened}\\b`, 'i').test(extractColor.trim());
}

/**
 * Extract color string conflicts with measured crop HSL (classic olive-as-black;
 * footwear softens orange/brown/tan vs mid-warm crop — never white→brown).
 */
export function extractColorConflictsWithCrop(
	extractColor: string | null | undefined,
	crop: AppearanceColorSignature,
	options?: { category?: string | null }
): boolean {
	const color = (extractColor || '').trim();
	if (!color) return false;

	if (DARK_EXTRACT_RE.test(color)) {
		if (isNearBlack(crop) || isDarkNeutral(crop)) return false;
		return true;
	}
	// Footwear warm-band (orange↔brown) before generic white gate.
	if (extractWarmFamilyConflictsWithCrop(color, crop, options?.category)) {
		return true;
	}
	if (WHITE_EXTRACT_RE.test(color)) {
		// Christmas white Pumas: warm cast makes crop mid-warm mid-L — keep white.
		if (isWarmCastWhiteFootwearCrop(crop, options?.category)) return false;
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

function composeAppearance(params: {
	typeLabel: string;
	color: string;
	label: string;
	reconciled: boolean;
	outcome: ClosetAppearanceOutcome;
}): ClosetAppearance {
	return {
		typeLabel: params.typeLabel,
		color: params.color,
		label: params.label,
		reconciled: params.reconciled,
		outcome: params.outcome,
	};
}

/**
 * Single hygiene entrypoint for create / ask→new / packshot / preview / backfill.
 *
 * Ordered stages:
 * 1. Junk peek labels → `outcome: 'ignore'` (same family as createGate / extract sanitize)
 * 2. Junk / over-specific type cleanup (rename via taxonomy when gate keeps the row)
 * 3. Type normalize (subcategory maps, strip color + style bias)
 * 4. Color reconcile (crop HSL when extract conflicts)
 * 5. Compose display `label`
 */
export function hygienizeClosetAppearance(input: ClosetAppearanceInput): ClosetAppearance {
	const category = normalizeTaxonomy(input.category);
	const subcategory = normalizeTaxonomy(input.subcategory);
	const extractColor = (input.color || '').trim();
	const crop = input.cropColor;

	const hslOpts = { category };

	// Defense in depth with extract sanitize + createGate — never "rescue" into a display tile.
	if (isJunkPeekExtractLabel(input.label)) {
		const typeLabel = subcategoryFallback(subcategory, category);
		const color = extractColor || (crop ? hslToPrimaryColorWord(crop, hslOpts) : '');
		const label = color ? `${color} ${typeLabel}`.trim() : typeLabel;
		return composeAppearance({
			typeLabel,
			color,
			label,
			reconciled: true,
			outcome: 'ignore',
		});
	}

	const typeLabel = closetTypePhrase(input);

	// White footwear + warm indoor cast: mean crop looks orange/brown. Prefer white when
	// extract is white, a warm nickname (orange/brown/tan), or empty — never freeze brown.
	if (crop && isWarmCastWhiteFootwearCrop(crop, category)) {
		const warmNickname = WARM_FAMILY_EXTRACT_RE.test(extractColor);
		const whiteExtract = WHITE_EXTRACT_RE.test(extractColor);
		if (whiteExtract || warmNickname || !extractColor) {
			const color = 'white';
			const label = `${color} ${typeLabel}`.trim();
			const reconciled =
				label.toLowerCase() !== (input.label || '').trim().toLowerCase() ||
				color.toLowerCase() !== extractColor.toLowerCase();
			return composeAppearance({
				typeLabel,
				color,
				label,
				reconciled,
				outcome: reconciled ? 'rename' : 'keep',
			});
		}
	}

	if (crop && extractColorConflictsWithCrop(extractColor, crop, hslOpts)) {
		const color = hslToPrimaryColorWord(crop, hslOpts);
		return composeAppearance({
			typeLabel,
			color,
			label: `${color} ${typeLabel}`.trim(),
			reconciled: true,
			outcome: 'rename',
		});
	}

	const color = extractColor || (crop ? hslToPrimaryColorWord(crop, hslOpts) : '');
	const label = color ? `${color} ${typeLabel}`.trim() : typeLabel;
	const reconciled =
		label.toLowerCase() !== (input.label || '').trim().toLowerCase() ||
		color.toLowerCase() !== extractColor.toLowerCase();

	return composeAppearance({
		typeLabel,
		color,
		label,
		reconciled,
		outcome: reconciled ? 'rename' : 'keep',
	});
}

/** Alias used by create / ask→new — same as `hygienizeClosetAppearance`. */
export const reconcileClosetAppearance = hygienizeClosetAppearance;
