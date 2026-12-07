import { createClosetDB } from '../../db';
import {
	createCutoutService,
	evaluateFaceCutoutPng,
	falBirefnetMatte,
	falNanoBananaFlatlay,
	opaqueMeanLumaForPackshotBg,
	passesFaceQuality,
	packshotRenderPolicy,
	passesFootwearStudioCutout,
	usesGenerativePackshot,
} from '../segmentation';
import { faceSourceFromKeys } from '../../utils/closet_face';
import { Logger } from '../../utils/logger.utils';
import { signDownloadUrlForKey } from '../../utils/assets.utils';
import { resolvePackshotStudioBackground } from '../../utils/packshot_background';
import { hygienizedPackshotHints } from './packshotLabel';
import { buildFootwearStudioCard } from './studioFaceCard';

export type GarmentFaceJobType = 'cutout' | 'packshot';

export type GarmentFaceJob = {
	type: GarmentFaceJobType;
	userId: string;
	closetItemId: string;
	imageKey: string;
	label: string;
	/** Extract color — packshot prompt hint; reference pixels win on conflict. */
	color?: string | null;
	category?: string | null;
	subcategory?: string | null;
	boundingBox: { x: number; y: number; width: number; height: number };
	/** Required for packshot when cutting from the wear photo. */
	sourceImageKey?: string;
	/**
	 * When true, after cutout settles (store or quality reject), enqueue packshot.
	 * Used so cutout and packshot never race on the same tile.
	 */
	followWithPackshot?: boolean;
};

export type GarmentFaceEnqueuePlan = 'cutout_then_packshot' | 'packshot' | 'cutout' | 'none';

/** Pure enqueue planner — cutout completes before packshot when both flags are on. */
export function garmentFaceEnqueuePlan(flags: {
	cutoutEnabled: boolean;
	packshotEnabled: boolean;
}): GarmentFaceEnqueuePlan {
	if (flags.cutoutEnabled && flags.packshotEnabled) return 'cutout_then_packshot';
	if (flags.packshotEnabled) return 'packshot';
	if (flags.cutoutEnabled) return 'cutout';
	return 'none';
}

function envFlagTrue(value: unknown): boolean {
	return String(value || '').toLowerCase() === 'true';
}

export class GarmentFaceService {
	constructor(
		private env: Env,
		private log: Logger
	) {}

	async process(job: GarmentFaceJob, ctx?: ExecutionContext): Promise<void> {
		if (job.type === 'packshot') {
			await this.processPackshot(job, ctx);
			return;
		}
		await this.processCutout(job, ctx);
	}

	private closet() {
		return createClosetDB(this.env.GOSTYLENS_DB);
	}

	private async processCutout(job: GarmentFaceJob, ctx?: ExecutionContext): Promise<void> {
		const log = this.log.child({
			service: 'garment_face',
			job_type: 'cutout',
			closet_item_id: job.closetItemId,
			user_id: job.userId,
		});
		const cutout = createCutoutService(this.env, log);
		const result = await cutout.cutoutFaceFromR2({
			imageKey: job.imageKey,
			boundingBox: job.boundingBox,
			label: job.label,
			category: job.category,
			ctx,
		});

		if (!result.verdict.ok) {
			log.info('garment_face_cutout_rejected', {
				reason: result.verdict.reason,
				opaque_frac: result.quality.opaqueFrac,
				mean_luma: result.quality.meanLuma,
			});
			await this.enqueueFollowPackshot(job, log, { cutoutTrusted: false });
			return;
		}

		if (!result.pngBytes.length) {
			log.info('garment_face_cutout_rejected', { reason: 'empty_png' });
			await this.enqueueFollowPackshot(job, log, { cutoutTrusted: false });
			return;
		}

		let pngBytes = result.pngBytes;
		try {
			const samKey = `cutouts/faces/${job.closetItemId}/sam-${crypto.randomUUID()}.png`;
			await this.env.OUTFIT_PHOTOS_BUCKET.put(samKey, result.pngBytes, {
				httpMetadata: { contentType: 'image/png' },
			});
			const matte = await falBirefnetMatte({
				apiKey: this.env.FAL_KEY,
				imageUrl: await signDownloadUrlForKey(samKey),
				log,
				ctx,
			});
			const matteQuality = await evaluateFaceCutoutPng(matte, result.maskScore ?? null);
			const matteVerdict = passesFaceQuality(matteQuality, { category: job.category });
			if (matteVerdict.ok) {
				pngBytes = matte;
			} else {
				// Quality reject is terminal (ack) — same crop will not magically pass.
				log.info('garment_face_matte_rejected', { reason: matteVerdict.reason });
				await this.enqueueFollowPackshot(job, log, { cutoutTrusted: false });
				return;
			}
		} catch (err) {
			// Transient Fal/network errors should retry via the queue.
			log.warn('garment_face_matte_failed', {
				error: err instanceof Error ? err.message : String(err),
			});
			throw err;
		}

		const cutoutKey = `cutouts/faces/${job.closetItemId}/cutout-${crypto.randomUUID()}.png`;
		await this.env.OUTFIT_PHOTOS_BUCKET.put(cutoutKey, pngBytes, {
			httpMetadata: { contentType: 'image/png' },
		});

		const updated = await this.closet().updateClosetItemFace({
			userId: job.userId,
			closetItemId: job.closetItemId,
			cutoutImageKey: cutoutKey,
		});
		if (!updated) {
			log.warn('garment_face_cutout_persist_missed', { cutout_image_key: cutoutKey });
			await this.enqueueFollowPackshot(job, log, { cutoutTrusted: false });
			return;
		}
		log.info('garment_face_cutout_stored', { cutout_image_key: cutoutKey });
		await this.enqueueFollowPackshot(job, log, { cutoutTrusted: true });
	}

	private async enqueueFollowPackshot(
		job: GarmentFaceJob,
		log: Logger,
		_opts: { cutoutTrusted: boolean }
	): Promise<void> {
		if (!job.followWithPackshot) return;
		const { followWithPackshot: _follow, type: _type, ...rest } = job;
		// Cutout settled (store or reject): apparel generative packshot, or footwear studio card
		// (uses trusted cutout when stored, else padded crop).
		await maybeEnqueueGarmentFacePackshot(this.env, rest, log, { afterCutoutSettled: true });
	}

	private async processPackshot(job: GarmentFaceJob, ctx?: ExecutionContext): Promise<void> {
		const log = this.log.child({
			service: 'garment_face',
			job_type: 'packshot',
			closet_item_id: job.closetItemId,
			user_id: job.userId,
		});
		const existing = await this.closet().getClosetItemFace(job.userId, job.closetItemId);
		if (existing?.flatlay_image_key?.trim()) {
			log.info('garment_face_packshot_skip_existing', {
				flatlay_image_key: existing.flatlay_image_key,
			});
			return;
		}

		if (!usesGenerativePackshot(job.category)) {
			await this.processFootwearStudioCard(job, log, ctx);
			return;
		}

		const cutoutKey = existing?.cutout_image_key?.trim() || '';
		let sourceKey: string;
		let sourceKind: 'cutout' | 'padded_crop';
		let sourceBytes: ArrayBuffer | null = null;
		let sourceContentType: string | null = null;
		if (cutoutKey) {
			sourceKey = cutoutKey;
			sourceKind = 'cutout';
			const obj = await this.env.OUTFIT_PHOTOS_BUCKET.get(cutoutKey);
			if (obj) {
				sourceBytes = await obj.arrayBuffer();
				sourceContentType = obj.httpMetadata?.contentType || 'image/png';
			}
		} else {
			// Apparel: never feed the full outfit photo — padded crop only.
			const cutout = createCutoutService(this.env, log);
			const cropped = await cutout.cropFaceJpegFromR2({
				imageKey: job.sourceImageKey || job.imageKey,
				boundingBox: job.boundingBox,
				label: job.label,
				category: job.category,
			});
			sourceKey = cropped.cropImageKey;
			sourceKind = 'padded_crop';
			sourceBytes = cropped.cropJpeg;
			sourceContentType = 'image/jpeg';
			log.info('garment_face_packshot_using_padded_crop', {
				crop_image_key: sourceKey,
				crop_width: cropped.cropWidth,
				crop_height: cropped.cropHeight,
			});
		}

		const meanLuma =
			sourceBytes != null
				? await opaqueMeanLumaForPackshotBg({
						bytes: sourceBytes,
						contentType: sourceContentType,
						images: this.env.IMAGES,
					})
				: null;
		const { typeLabel, colorHint, appearance } = hygienizedPackshotHints({
			label: job.label,
			color: job.color,
			category: job.category,
			subcategory: job.subcategory,
		});
		const studioBg = resolvePackshotStudioBackground({ color: appearance.color, meanLuma });
		if (appearance.reconciled) {
			log.info('closet_appearance_reconciled', {
				closet_item_id: job.closetItemId,
				extract_label: job.label,
				extract_color: job.color,
				label: appearance.label,
				color: appearance.color,
				appearance_outcome: appearance.outcome,
				surface: 'packshot',
			});
		}
		const sourceUrl = await signDownloadUrlForKey(sourceKey);
		const packshot = await falNanoBananaFlatlay({
			apiKey: this.env.FAL_KEY,
			imageUrl: sourceUrl,
			label: typeLabel,
			color: colorHint,
			meanLuma,
			category: job.category,
			subcategory: job.subcategory,
			log,
			ctx,
		});
		const flatlayKey = `cutouts/faces/${job.closetItemId}/flatlay-${crypto.randomUUID()}.png`;
		await this.env.OUTFIT_PHOTOS_BUCKET.put(flatlayKey, packshot.pngBytes, {
			httpMetadata: { contentType: 'image/png' },
		});
		const updated = await this.closet().updateClosetItemFace({
			userId: job.userId,
			closetItemId: job.closetItemId,
			flatlayImageKey: flatlayKey,
		});
		if (!updated) {
			log.warn('garment_face_packshot_persist_missed', { flatlay_image_key: flatlayKey });
			return;
		}
		log.info('garment_face_packshot_stored', {
			flatlay_image_key: flatlayKey,
			packshot_source: sourceKind,
			packshot_type_label: typeLabel,
			packshot_color_hint: colorHint,
			packshot_background: studioBg.hex,
			packshot_mean_luma: meanLuma != null ? Number(meanLuma.toFixed(1)) : null,
			face_source: faceSourceFromKeys({
				cutoutImageKey: cutoutKey || existing?.cutout_image_key,
				flatlayImageKey: flatlayKey,
			}),
		});
	}

	/**
	 * Footwear browse face — studio letterbox by default (real pixels).
	 * Opt-in generative: `PACKSHOT_FOOTWEAR_GENERATIVE=true` + studio-trusted cutout
	 * (baseline bake-off: generative invents wrong shoes; keep off unless bake-off asks).
	 */
	private async processFootwearStudioCard(job: GarmentFaceJob, log: Logger, ctx?: ExecutionContext): Promise<void> {
		const existing = await this.closet().getClosetItemFace(job.userId, job.closetItemId);
		const cutoutKey = existing?.cutout_image_key?.trim() || '';
		const { typeLabel, colorHint, appearance } = hygienizedPackshotHints({
			label: job.label,
			color: job.color,
			category: job.category,
			subcategory: job.subcategory,
		});
		if (appearance.reconciled) {
			log.info('closet_appearance_reconciled', {
				closet_item_id: job.closetItemId,
				extract_label: job.label,
				extract_color: job.color,
				label: appearance.label,
				color: appearance.color,
				appearance_outcome: appearance.outcome,
				surface: 'footwear_studio',
			});
		}

		const loadPaddedCrop = async () => {
			return createCutoutService(this.env, log).cropFaceJpegFromR2({
				imageKey: job.sourceImageKey || job.imageKey,
				boundingBox: job.boundingBox,
				label: job.label,
				category: job.category,
			});
		};

		let trustedCutoutKey: string | null = null;
		let trustedCutoutMeanLuma: number | null = null;
		let trustedCutoutBytes: ArrayBuffer | null = null;
		let trustedCutoutContentType: string | null = null;
		if (cutoutKey) {
			const obj = await this.env.OUTFIT_PHOTOS_BUCKET.get(cutoutKey);
			if (obj) {
				const cutoutBytes = await obj.arrayBuffer();
				const quality = await evaluateFaceCutoutPng(new Uint8Array(cutoutBytes), null);
				const verdict = passesFootwearStudioCutout(quality);
				if (verdict.ok) {
					trustedCutoutKey = cutoutKey;
					trustedCutoutMeanLuma = quality.meanLuma;
					trustedCutoutBytes = cutoutBytes;
					trustedCutoutContentType = obj.httpMetadata?.contentType || 'image/png';
					log.info('garment_face_footwear_cutout_trusted', {
						cutout_image_key: cutoutKey,
						opaque_frac: quality.opaqueFrac,
						fill_density: quality.fillDensity,
						mean_luma: Number(quality.meanLuma.toFixed(1)),
					});
				} else {
					log.info('garment_face_footwear_studio_cutout_untrusted', {
						cutout_image_key: cutoutKey,
						reason: verdict.reason,
						opaque_frac: quality.opaqueFrac,
						fill_density: quality.fillDensity,
						mean_luma: quality.meanLuma,
					});
				}
			} else {
				log.warn('garment_face_footwear_cutout_missing_object', { cutout_image_key: cutoutKey });
			}
		}

		const footwearGenerative = envFlagTrue(this.env.PACKSHOT_FOOTWEAR_GENERATIVE);
		const footwearPolicy = packshotRenderPolicy(job.category, { footwearGenerative });
		if (trustedCutoutKey && footwearPolicy === 'generative') {
			try {
				const sourceUrl = await signDownloadUrlForKey(trustedCutoutKey);
				const packshot = await falNanoBananaFlatlay({
					apiKey: this.env.FAL_KEY,
					imageUrl: sourceUrl,
					label: typeLabel,
					color: colorHint,
					meanLuma: trustedCutoutMeanLuma,
					category: job.category,
					subcategory: job.subcategory,
					log,
					ctx,
				});
				const flatlayKey = `cutouts/faces/${job.closetItemId}/flatlay-${crypto.randomUUID()}.png`;
				await this.env.OUTFIT_PHOTOS_BUCKET.put(flatlayKey, packshot.pngBytes, {
					httpMetadata: { contentType: 'image/png' },
				});
				const updated = await this.closet().updateClosetItemFace({
					userId: job.userId,
					closetItemId: job.closetItemId,
					flatlayImageKey: flatlayKey,
				});
				if (!updated) {
					log.warn('garment_face_packshot_persist_missed', { flatlay_image_key: flatlayKey });
					return;
				}
				const studioBg = resolvePackshotStudioBackground({
					color: appearance.color,
					meanLuma: trustedCutoutMeanLuma,
				});
				log.info('garment_face_packshot_stored', {
					flatlay_image_key: flatlayKey,
					packshot_source: 'cutout',
					packshot_model: packshot.model,
					packshot_type_label: typeLabel,
					packshot_color_hint: colorHint,
					packshot_background: studioBg.hex,
					packshot_mean_luma:
						trustedCutoutMeanLuma != null ? Number(trustedCutoutMeanLuma.toFixed(1)) : null,
					footwear_generative: true,
					face_source: faceSourceFromKeys({
						cutoutImageKey: trustedCutoutKey,
						flatlayImageKey: flatlayKey,
					}),
				});
				return;
			} catch (err) {
				log.warn('garment_face_footwear_generative_failed_fallback_studio', {
					cutout_image_key: trustedCutoutKey,
					error: err instanceof Error ? err.message : String(err),
				});
				// Fall through to studio pad from the trusted cutout.
			}
		} else if (trustedCutoutKey && !footwearGenerative) {
			log.info('garment_face_footwear_studio_skip_generative', {
				cutout_image_key: trustedCutoutKey,
				reason: 'PACKSHOT_FOOTWEAR_GENERATIVE_off',
			});
		}

		let imageBytes: ArrayBuffer;
		let source: 'cutout' | 'padded_crop';
		let contentType: string;
		let cutoutImageKey: string | null = trustedCutoutKey;
		let meanLuma: number | null = trustedCutoutMeanLuma;

		if (trustedCutoutKey && trustedCutoutBytes) {
			imageBytes = trustedCutoutBytes;
			source = 'cutout';
			contentType = trustedCutoutContentType || 'image/png';
			log.info('garment_face_footwear_studio_using_cutout', {
				cutout_image_key: trustedCutoutKey,
				after_generative_fallback: footwearGenerative,
			});
		} else if (trustedCutoutKey) {
			const obj = await this.env.OUTFIT_PHOTOS_BUCKET.get(trustedCutoutKey);
			if (!obj) {
				cutoutImageKey = null;
				const cropped = await loadPaddedCrop();
				imageBytes = cropped.cropJpeg;
				source = 'padded_crop';
				contentType = 'image/jpeg';
				meanLuma = await opaqueMeanLumaForPackshotBg({
					bytes: imageBytes,
					contentType,
					images: this.env.IMAGES,
				});
			} else {
				imageBytes = await obj.arrayBuffer();
				source = 'cutout';
				contentType = obj.httpMetadata?.contentType || 'image/png';
				meanLuma =
					trustedCutoutMeanLuma ??
					(await opaqueMeanLumaForPackshotBg({
						bytes: imageBytes,
						contentType,
						images: this.env.IMAGES,
					}));
				log.info('garment_face_footwear_studio_using_cutout', {
					cutout_image_key: trustedCutoutKey,
					after_generative_fallback: footwearGenerative,
				});
			}
		} else {
			const cropped = await loadPaddedCrop();
			imageBytes = cropped.cropJpeg;
			source = 'padded_crop';
			contentType = 'image/jpeg';
			meanLuma = await opaqueMeanLumaForPackshotBg({
				bytes: imageBytes,
				contentType,
				images: this.env.IMAGES,
			});
			log.info('garment_face_footwear_studio_using_padded_crop', {
				crop_image_key: cropped.cropImageKey,
			});
		}

		const studio = await buildFootwearStudioCard({
			images: this.env.IMAGES,
			imageBytes,
			source,
			contentType,
			color: appearance.color,
			meanLuma,
		});
		const flatlayKey = `cutouts/faces/${job.closetItemId}/flatlay-${crypto.randomUUID()}.jpg`;
		await this.env.OUTFIT_PHOTOS_BUCKET.put(flatlayKey, studio.bytes, {
			httpMetadata: { contentType: studio.contentType },
		});
		const updated = await this.closet().updateClosetItemFace({
			userId: job.userId,
			closetItemId: job.closetItemId,
			flatlayImageKey: flatlayKey,
		});
		if (!updated) {
			log.warn('garment_face_packshot_persist_missed', { flatlay_image_key: flatlayKey });
			return;
		}
		log.info('garment_face_packshot_stored', {
			flatlay_image_key: flatlayKey,
			packshot_source: source === 'cutout' ? 'studio_cutout' : 'studio_crop',
			packshot_model: studio.model,
			packshot_background: studio.background,
			packshot_mean_luma: meanLuma != null ? Number(meanLuma.toFixed(1)) : null,
			packshot_type_label: typeLabel,
			footwear_generative: false,
			face_source: faceSourceFromKeys({
				cutoutImageKey,
				flatlayImageKey: flatlayKey,
			}),
		});
	}
}

export function createGarmentFaceService(env: Env, log: Logger) {
	return new GarmentFaceService(env, log);
}

/** Enqueue gated SAM cutout when env flag is on (off by default — Fal cost). */
export async function maybeEnqueueGarmentFaceCutout(
	env: Env,
	job: Omit<GarmentFaceJob, 'type'>,
	log?: Logger
): Promise<boolean> {
	if (!envFlagTrue(env.GARMENT_FACE_CUTOUT_ENABLED)) {
		return false;
	}
	const queue = env.CLOSET_GARMENT_FACE_QUEUE;
	if (!queue) {
		log?.warn('garment_face_queue_missing');
		return false;
	}
	await queue.send({ ...job, type: 'cutout' } satisfies GarmentFaceJob);
	log?.info('garment_face_cutout_enqueued', {
		closet_item_id: job.closetItemId,
		follow_with_packshot: Boolean(job.followWithPackshot),
	});
	return true;
}

/** Packshot for display faces — caller gates (create / ask→new / ask→same; never pending). */
export async function enqueueGarmentFacePackshot(
	env: Env,
	job: Omit<GarmentFaceJob, 'type'>,
	log?: Logger
): Promise<void> {
	const queue = env.CLOSET_GARMENT_FACE_QUEUE;
	if (!queue) {
		throw new Error('CLOSET_GARMENT_FACE_QUEUE is not bound');
	}
	await queue.send({ ...job, type: 'packshot' } satisfies GarmentFaceJob);
	log?.info('garment_face_packshot_enqueued', { closet_item_id: job.closetItemId });
}

/**
 * Enqueue generative packshot when env flag is on (off by default — Fal $).
 * Soft-fails when the queue binding is missing.
 *
 * When cutout is also enabled and this tile has no cutout yet, enqueues cutout with
 * `followWithPackshot` instead so packshot never races ahead of (or without) cutout.
 */
export async function maybeEnqueueGarmentFacePackshot(
	env: Env,
	job: Omit<GarmentFaceJob, 'type'>,
	log?: Logger,
	options?: { afterCutoutSettled?: boolean }
): Promise<boolean> {
	if (!envFlagTrue(env.GARMENT_FACE_PACKSHOT_ENABLED)) {
		return false;
	}
	const queue = env.CLOSET_GARMENT_FACE_QUEUE;
	if (!queue) {
		log?.warn('garment_face_queue_missing');
		return false;
	}

	// If cutout is enabled and missing, run cutout first then packshot
	// (apparel generative / footwear studio — may use trusted cutout).
	if (
		!options?.afterCutoutSettled &&
		envFlagTrue(env.GARMENT_FACE_CUTOUT_ENABLED) &&
		!job.followWithPackshot
	) {
		const face = await createClosetDB(env.GOSTYLENS_DB).getClosetItemFace(job.userId, job.closetItemId);
		if (!face?.cutout_image_key?.trim()) {
			const cutoutOk = await maybeEnqueueGarmentFaceCutout(
				env,
				{ ...job, followWithPackshot: true },
				log
			);
			if (cutoutOk) {
				log?.info('garment_face_packshot_deferred_to_cutout', {
					closet_item_id: job.closetItemId,
				});
				return true;
			}
			// Cutout enqueue failed (flag/queue) — fall through to packshot on padded crop.
		}
	}

	const { followWithPackshot: _follow, ...packJob } = job;
	await queue.send({ ...packJob, type: 'packshot' } satisfies GarmentFaceJob);
	log?.info('garment_face_packshot_enqueued', { closet_item_id: job.closetItemId });
	return true;
}

type CreatedFaceItem = {
	identity_status?: string;
	is_new_closet_item?: boolean;
	closet_item_id?: string | null;
	label?: string;
	color?: string | null;
	category?: string | null;
	subcategory?: string | null;
	bounding_box?: GarmentFaceJob['boundingBox'] | null;
};

/**
 * After identity create (queue or admin HTTP extract): enqueue cutout + packshot
 * for each new tile. Flag-gated; safe no-op when disabled / unbound.
 * When both flags are on, only cutout is enqueued — packshot follows after cutout settles.
 */
export async function enqueueGarmentFacesForCreatedItems(
	env: Env,
	params: {
		userId: string;
		imageKey: string;
		items: CreatedFaceItem[];
	},
	log?: Logger
): Promise<void> {
	const plan = garmentFaceEnqueuePlan({
		cutoutEnabled: envFlagTrue(env.GARMENT_FACE_CUTOUT_ENABLED),
		packshotEnabled: envFlagTrue(env.GARMENT_FACE_PACKSHOT_ENABLED),
	});
	if (plan === 'none') return;

	const closet = createClosetDB(env.GOSTYLENS_DB);
	for (const item of params.items) {
		if (
			item.identity_status !== 'created' ||
			!item.is_new_closet_item ||
			!item.closet_item_id ||
			!item.bounding_box ||
			!item.label
		) {
			continue;
		}
		// Prefer D1 appearance (hygiened at create) over the in-memory extract copy.
		const summary = await closet.getClosetItemSummary(item.closet_item_id);
		const faceJob: Omit<GarmentFaceJob, 'type'> = {
			userId: params.userId,
			closetItemId: item.closet_item_id,
			imageKey: params.imageKey,
			sourceImageKey: params.imageKey,
			label: summary?.label || item.label,
			color: summary?.color ?? item.color,
			category: summary?.category || item.category,
			subcategory: summary?.subcategory || item.subcategory,
			boundingBox: item.bounding_box,
		};

		if (plan === 'cutout_then_packshot') {
			// Apparel + footwear: cutout first; packshot follows (footwear studio prefers cutout).
			await maybeEnqueueGarmentFaceCutout(env, { ...faceJob, followWithPackshot: true }, log);
			continue;
		}
		if (plan === 'cutout') {
			await maybeEnqueueGarmentFaceCutout(env, faceJob, log);
			continue;
		}
		await maybeEnqueueGarmentFacePackshot(env, faceJob, log);
	}
}
