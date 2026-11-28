import { decodePngRgbaImage } from '../identity/encode/cropColor';
import type { BoxPad } from '../../utils/bounding_box';
import { closetTilePad } from '../../utils/bounding_box';

/** Alpha above this counts as garment (SAM apply_mask PNGs). */
export const FACE_OPAQUE_ALPHA = 32;

/** Reject near-empty mattes (boots blob / empty jacket). */
export const FACE_MIN_OPAQUE_FRAC = 0.06;

/** Reject masks that barely cut anything (full-frame opaque). */
export const FACE_MAX_OPAQUE_FRAC = 0.97;

/** Opaque pixel bbox must cover a usable share of the frame. */
export const FACE_MIN_OPAQUE_BBOX_FRAC = 0.08;

/** When Fal returns a score, require at least this (0–1 scale). */
export const FACE_MIN_MASK_SCORE = 0.45;

/**
 * Mean luma (0–255) of opaque pixels. Near-black voids (boots/cap on black) pass alpha
 * but fail this — wardrobe faces need visible fabric.
 */
export const FACE_MIN_MEAN_LUMA = 18;

/** Reject flat black / hollow outlines with no tonal variation. */
export const FACE_MIN_LUMA_STD = 10;

/** opaque_count / opaque_bbox_area — hollow edge outlines score low. */
export const FACE_MIN_FILL_DENSITY = 0.22;

/**
 * Footwear cutouts that barely clear the default gate are still junk (boots smoke).
 * Stricter thresholds before we trust a matte enough to drive generative packshot.
 */
export const FACE_FOOTWEAR_MIN_OPAQUE_FRAC = 0.12;
export const FACE_FOOTWEAR_MIN_OPAQUE_BBOX_FRAC = 0.18;
export const FACE_FOOTWEAR_MIN_FILL_DENSITY = 0.35;
export const FACE_FOOTWEAR_MIN_MEAN_LUMA = 28;
export const FACE_FOOTWEAR_MIN_LUMA_STD = 14;
export const FACE_FOOTWEAR_MIN_MASK_SCORE = 0.55;
/** Reject tiny on-foot crops before SAM — not enough signal for a trusted shoe matte. */
export const FACE_FOOTWEAR_MIN_CROP_SIDE = 96;

/**
 * Studio-card prefer-cutout bar (stricter than store gate).
 * Junk boots mattes often clear store thresholds but look like holey blobs on mint.
 */
export const FACE_FOOTWEAR_STUDIO_MIN_OPAQUE_FRAC = 0.22;
export const FACE_FOOTWEAR_STUDIO_MIN_FILL_DENSITY = 0.55;
export const FACE_FOOTWEAR_STUDIO_MIN_SIDE = 128;

export type FaceQualityMetrics = {
	width: number;
	height: number;
	opaqueFrac: number;
	opaqueBboxFrac: number;
	/** Mean luma of opaque pixels (0–255); 0 when none. */
	meanLuma: number;
	/** Population std of opaque luma; 0 when &lt;2 opaque pixels. */
	lumaStd: number;
	/** Opaque pixels / opaque bbox area (0–1). */
	fillDensity: number;
	maskScore: number | null;
};

export type FaceQualityVerdict = {
	ok: boolean;
	reason: string;
	metrics: FaceQualityMetrics;
};

/**
 * Pad for crop-then-SAM faces: start from closet tile pad, tighten footwear/accessories
 * so floor / pant cuff compete less with the garment.
 */
export function faceCutoutPad(category?: string | null): BoxPad {
	const base = closetTilePad(category);
	switch (category) {
		case 'footwear':
			return {
				...base,
				fraction: 0.12,
				min: 1.5,
				max: 6,
				sideMax: 12,
				top: 0.7,
				bottom: 1.35,
				left: 1.15,
				right: 1.15,
			};
		case 'accessory':
			return {
				...base,
				fraction: 0.14,
				max: 7,
				top: 1.4,
				bottom: 1.0,
				left: 1.1,
				right: 1.1,
			};
		default:
			return base;
	}
}

/** Categories where box-first SAM2 often grabs person/floor — prefer SAM3 label on crop. */
export function facePrefersSam3First(category?: string | null): boolean {
	return category === 'footwear' || category === 'accessory';
}

export function isFootwearCategory(category?: string | null): boolean {
	return (category || '').trim().toLowerCase() === 'footwear';
}

/**
 * Per-category packshot render policy (hybrid routing).
 * - apparel / accessory → generative (`fal-ai/nano-banana/edit`)
 * - footwear → studio letterbox (real pixels); generative only if explicitly opted in
 */
export type PackshotRenderPolicy = 'generative' | 'studio';

export function packshotRenderPolicy(
	category?: string | null,
	options?: { footwearGenerative?: boolean }
): PackshotRenderPolicy {
	if (isFootwearCategory(category)) {
		return options?.footwearGenerative ? 'generative' : 'studio';
	}
	return 'generative';
}

/**
 * Category-level enqueue routing: footwear stays on the footwear packshot path
 * (studio letterbox by default; optional Nano Banana only if `PACKSHOT_FOOTWEAR_GENERATIVE`).
 * Apparel / accessories always use generative packshot.
 */
export function usesGenerativePackshot(category?: string | null): boolean {
	return packshotRenderPolicy(category) === 'generative';
}

/**
 * @deprecated Footwear no longer requires a cutout (studio card from padded crop).
 * Kept for call-site clarity; always false.
 */
export function packshotRequiresTrustedCutout(_category?: string | null): boolean {
	return false;
}

export type FaceQualityThresholds = {
	minOpaqueFrac: number;
	maxOpaqueFrac: number;
	minOpaqueBboxFrac: number;
	minFillDensity: number;
	minMeanLuma: number;
	minLumaStd: number;
	minMaskScore: number;
};

export function faceQualityThresholds(category?: string | null): FaceQualityThresholds {
	if (isFootwearCategory(category)) {
		return {
			minOpaqueFrac: FACE_FOOTWEAR_MIN_OPAQUE_FRAC,
			maxOpaqueFrac: FACE_MAX_OPAQUE_FRAC,
			minOpaqueBboxFrac: FACE_FOOTWEAR_MIN_OPAQUE_BBOX_FRAC,
			minFillDensity: FACE_FOOTWEAR_MIN_FILL_DENSITY,
			minMeanLuma: FACE_FOOTWEAR_MIN_MEAN_LUMA,
			minLumaStd: FACE_FOOTWEAR_MIN_LUMA_STD,
			minMaskScore: FACE_FOOTWEAR_MIN_MASK_SCORE,
		};
	}
	return {
		minOpaqueFrac: FACE_MIN_OPAQUE_FRAC,
		maxOpaqueFrac: FACE_MAX_OPAQUE_FRAC,
		minOpaqueBboxFrac: FACE_MIN_OPAQUE_BBOX_FRAC,
		minFillDensity: FACE_MIN_FILL_DENSITY,
		minMeanLuma: FACE_MIN_MEAN_LUMA,
		minLumaStd: FACE_MIN_LUMA_STD,
		minMaskScore: FACE_MIN_MASK_SCORE,
	};
}

/** Near-full-frame box on a crop so SAM2 focuses on the garment, not the outfit. */
export function cropLocalBoxPx(cropW: number, cropH: number, insetFrac = 0.02): [number, number, number, number] {
	const insetX = Math.max(1, Math.round(cropW * insetFrac));
	const insetY = Math.max(1, Math.round(cropH * insetFrac));
	return [
		insetX,
		insetY,
		Math.max(insetX + 1, cropW - insetX),
		Math.max(insetY + 1, cropH - insetY),
	];
}

function emptyMetrics(width: number, height: number, maskScore: number | null): FaceQualityMetrics {
	return {
		width,
		height,
		opaqueFrac: 0,
		opaqueBboxFrac: 0,
		meanLuma: 0,
		lumaStd: 0,
		fillDensity: 0,
		maskScore,
	};
}

function luma(r: number, g: number, b: number): number {
	return 0.299 * r + 0.587 * g + 0.114 * b;
}

export function evaluateFaceRgba(
	rgba: Uint8Array,
	width: number,
	height: number,
	maskScore: number | null = null
): FaceQualityMetrics {
	const pixels = width * height;
	if (pixels <= 0 || rgba.length < pixels * 4) {
		return emptyMetrics(width, height, maskScore);
	}

	let opaque = 0;
	let minX = width;
	let minY = height;
	let maxX = -1;
	let maxY = -1;
	let lumaSum = 0;
	let lumaSumSq = 0;

	for (let i = 0; i < pixels; i++) {
		const o = i * 4;
		const a = rgba[o + 3];
		if (a < FACE_OPAQUE_ALPHA) continue;
		opaque++;
		const x = i % width;
		const y = (i / width) | 0;
		if (x < minX) minX = x;
		if (y < minY) minY = y;
		if (x > maxX) maxX = x;
		if (y > maxY) maxY = y;
		const L = luma(rgba[o], rgba[o + 1], rgba[o + 2]);
		lumaSum += L;
		lumaSumSq += L * L;
	}

	if (opaque === 0) {
		return emptyMetrics(width, height, maskScore);
	}

	const opaqueFrac = opaque / pixels;
	const bboxArea = maxX >= minX && maxY >= minY ? (maxX - minX + 1) * (maxY - minY + 1) : 0;
	const opaqueBboxFrac = bboxArea > 0 ? bboxArea / pixels : 0;
	const meanLuma = lumaSum / opaque;
	const variance = Math.max(0, lumaSumSq / opaque - meanLuma * meanLuma);
	const lumaStd = Math.sqrt(variance);
	const fillDensity = bboxArea > 0 ? opaque / bboxArea : 0;

	return {
		width,
		height,
		opaqueFrac,
		opaqueBboxFrac,
		meanLuma,
		lumaStd,
		fillDensity,
		maskScore,
	};
}

export async function evaluateFaceCutoutPng(
	pngBytes: Uint8Array,
	maskScore: number | null = null
): Promise<FaceQualityMetrics> {
	const copy = new ArrayBuffer(pngBytes.byteLength);
	new Uint8Array(copy).set(pngBytes);
	const { rgba, width, height } = await decodePngRgbaImage(copy);
	return evaluateFaceRgba(rgba, width, height, maskScore);
}

function isPngMagic(bytes: Uint8Array): boolean {
	return bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
}

/**
 * Opaque mean luma (0–255) for packshot studio BG selection.
 * Prefers cutout alpha matte; JPEG/padded crops downsample via CF Images when provided.
 * Returns null when bytes cannot be measured (caller falls back to color label).
 */
export async function opaqueMeanLumaForPackshotBg(params: {
	bytes: ArrayBuffer | Uint8Array;
	contentType?: string | null;
	images?: ImagesBinding;
}): Promise<number | null> {
	const raw = params.bytes instanceof Uint8Array ? params.bytes : new Uint8Array(params.bytes);
	const type = (params.contentType || '').toLowerCase();
	const asPng = type.includes('png') || (!type && isPngMagic(raw));

	try {
		if (asPng) {
			const metrics = await evaluateFaceCutoutPng(raw, null);
			return metrics.opaqueFrac > 0 ? metrics.meanLuma : null;
		}
		if (!params.images) return null;
		const pngResponse = (
			await params.images
				.input(new Blob([raw]).stream())
				.transform({ width: 64, height: 64, fit: 'cover' })
				.output({ format: 'image/png' })
		).response();
		if (!pngResponse.ok) return null;
		const metrics = await evaluateFaceCutoutPng(new Uint8Array(await pngResponse.arrayBuffer()), null);
		return metrics.opaqueFrac > 0 ? metrics.meanLuma : null;
	} catch {
		return null;
	}
}

/** Rough ranking when both SAM2 and SAM3 fail the hard gate — prefer more visible fabric. */
export function faceQualityRank(metrics: FaceQualityMetrics): number {
	return metrics.meanLuma * metrics.opaqueFrac * Math.max(metrics.fillDensity, 0.01);
}

/**
 * Prefer this cutout as the footwear studio face (customer-visible).
 * Falls back to padded crop when the matte is holey / tiny even if it was stored.
 */
export function passesFootwearStudioCutout(metrics: FaceQualityMetrics): FaceQualityVerdict {
	const base = passesFaceQuality(metrics, { category: 'footwear' });
	if (!base.ok) return base;
	const { opaqueFrac, fillDensity, width, height } = metrics;
	const minSide = Math.min(width, height);
	if (opaqueFrac < FACE_FOOTWEAR_STUDIO_MIN_OPAQUE_FRAC) {
		return {
			ok: false,
			reason: `studio_opaque_frac ${opaqueFrac.toFixed(3)} < ${FACE_FOOTWEAR_STUDIO_MIN_OPAQUE_FRAC}`,
			metrics,
		};
	}
	if (fillDensity < FACE_FOOTWEAR_STUDIO_MIN_FILL_DENSITY) {
		return {
			ok: false,
			reason: `studio_fill_density ${fillDensity.toFixed(3)} < ${FACE_FOOTWEAR_STUDIO_MIN_FILL_DENSITY}`,
			metrics,
		};
	}
	if (minSide < FACE_FOOTWEAR_STUDIO_MIN_SIDE) {
		return {
			ok: false,
			reason: `studio_min_side ${minSide} < ${FACE_FOOTWEAR_STUDIO_MIN_SIDE}`,
			metrics,
		};
	}
	return { ok: true, reason: 'ok', metrics };
}

export function passesFaceQuality(
	metrics: FaceQualityMetrics,
	options?: { category?: string | null }
): FaceQualityVerdict {
	const t = faceQualityThresholds(options?.category);
	const { opaqueFrac, opaqueBboxFrac, meanLuma, lumaStd, fillDensity, maskScore } = metrics;
	if (maskScore != null && Number.isFinite(maskScore) && maskScore < t.minMaskScore) {
		return {
			ok: false,
			reason: `mask_score ${maskScore.toFixed(3)} < ${t.minMaskScore}`,
			metrics,
		};
	}
	if (opaqueFrac < t.minOpaqueFrac) {
		return {
			ok: false,
			reason: `opaque_frac ${opaqueFrac.toFixed(3)} < ${t.minOpaqueFrac}`,
			metrics,
		};
	}
	if (opaqueFrac > t.maxOpaqueFrac) {
		return {
			ok: false,
			reason: `opaque_frac ${opaqueFrac.toFixed(3)} > ${t.maxOpaqueFrac}`,
			metrics,
		};
	}
	if (opaqueBboxFrac < t.minOpaqueBboxFrac) {
		return {
			ok: false,
			reason: `opaque_bbox_frac ${opaqueBboxFrac.toFixed(3)} < ${t.minOpaqueBboxFrac}`,
			metrics,
		};
	}
	if (fillDensity < t.minFillDensity) {
		return {
			ok: false,
			reason: `fill_density ${fillDensity.toFixed(3)} < ${t.minFillDensity}`,
			metrics,
		};
	}
	if (meanLuma < t.minMeanLuma) {
		return {
			ok: false,
			reason: `mean_luma ${meanLuma.toFixed(1)} < ${t.minMeanLuma}`,
			metrics,
		};
	}
	if (lumaStd < t.minLumaStd) {
		return {
			ok: false,
			reason: `luma_std ${lumaStd.toFixed(1)} < ${t.minLumaStd}`,
			metrics,
		};
	}
	return { ok: true, reason: 'ok', metrics };
}
