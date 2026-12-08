import { error, RequestHandler } from 'itty-router';
import {
	createOutfitIdentityService,
	IdentityBusyError,
	IdentityRunLogEvents,
	identityRunChildContext,
	identityRunCompletedLogContext,
	mintIdentityRunId,
	summarizeIdentityRunItems,
} from 'services/identity';
import {
	buildIdentityRunArtifact,
	persistIdentityRunArtifact,
} from 'services/identity/logging/runArtifact';
import { getIsolatedItemUrl, signDownloadUrlForKey } from 'utils/assets.utils';
import { enqueueGarmentFacesForCreatedItems } from 'services/closet_face';
import { createUsersDB } from 'db';
import { env } from 'cloudflare:workers';
import { ApiRequest, AuthRequest } from 'types';
import type { OutfitExtractionResponse } from 'types/outfit_extraction';
import { logRouteError } from 'utils/error';
import { getLogger, withLogContext } from 'utils/loggerContext';

type ExtractOutfitBody = {
	imageUrl?: string;
	imageKey?: string;
	userId?: string;
	/**
	 * Admin/eval only: skip Claude + grounding and run identity on this extraction.
	 * Used by `extract:smoke --reuse-extract`.
	 */
	cachedExtraction?: OutfitExtractionResponse;
};

function parseAdminCachedExtraction(raw: unknown): OutfitExtractionResponse | undefined {
	if (!raw || typeof raw !== 'object') return undefined;
	const parsed = raw as OutfitExtractionResponse;
	if (!Array.isArray(parsed.items)) return undefined;
	return parsed;
}

const extractOutfitHandler: RequestHandler<ApiRequest> = async (request) => {
	try {
		const body = (await request.json()) as ExtractOutfitBody;
		const imageKeyParam = body.imageKey?.trim();
		let imageUrl = body.imageUrl?.trim();

		if (imageKeyParam && !imageUrl) {
			imageUrl = await signDownloadUrlForKey(imageKeyParam);
		}

		if (!imageUrl) {
			return error(400, 'imageUrl is required to extract from an outfit (or imageKey for admin)');
		}

		let userId: string | undefined;
		if (request.isAdmin) {
			userId = body.userId?.trim();
			if (!userId) {
				return error(400, 'userId is required when extracting with an admin API key');
			}
			const user = await createUsersDB(env.GOSTYLENS_DB).getUserById(userId);
			if (!user) {
				return error(404, 'User not found');
			}
		} else {
			userId = (request as AuthRequest).user?.dbId;
			if (!userId) {
				return error(401, 'Unauthorized: User profile not found in database. Please complete onboarding.');
			}
		}

		let imageKey = imageKeyParam || imageUrl;
		try {
			if (!imageKeyParam && imageUrl.startsWith('http')) {
				const url = new URL(imageUrl);
				imageKey = url.pathname.slice(1);
			}
		} catch {
			// Fallback to imageUrl
		}

		const cachedExtraction = request.isAdmin
			? parseAdminCachedExtraction(body.cachedExtraction)
			: undefined;
		if (body.cachedExtraction && !request.isAdmin) {
			return error(403, 'cachedExtraction is admin-only');
		}
		if (body.cachedExtraction && request.isAdmin && !cachedExtraction) {
			return error(400, 'cachedExtraction must include an items array');
		}

		const identityRunId = mintIdentityRunId();
		return await withLogContext(
			identityRunChildContext({
				identity_run_id: identityRunId,
				user_id: userId,
				image_key: imageKey,
			}),
			async () => {
				const log = getLogger();
				if (cachedExtraction) {
					log.info('outfit_extract_cached_reuse', {
						identity_run_id: identityRunId,
						item_count: cachedExtraction.items.length,
						image_key: imageKey,
					});
				}
				const processed = await createOutfitIdentityService(env).process({
					userId,
					imageUrl,
					imageKey,
					identityRunId,
					signal: request.signal,
					...(cachedExtraction
						? {
								cachedExtraction: {
									...cachedExtraction,
									image_url: imageUrl,
								},
							}
						: {}),
				});

				if (!processed) {
					log.warn('outfit_extraction_empty_result', { identity_run_id: identityRunId });
					return error(400, 'Failed to extract outfit items');
				}

				// Parity with closet_identity queue: smoke/admin sync extract also gets faces.
				try {
					await enqueueGarmentFacesForCreatedItems(env, {
						userId,
						imageKey,
						items: processed.items,
					});
				} catch (err) {
					log.warn('garment_face_enqueue_hook_failed', {
						outfit_id: processed.outfit_id,
						error_message: err instanceof Error ? err.message : String(err),
					});
				}

				const summary = summarizeIdentityRunItems(processed.items);
				log.info(
					IdentityRunLogEvents.JOB_COMPLETED,
					identityRunCompletedLogContext({
						identity_run_id: identityRunId,
						user_id: userId,
						image_key: imageKey,
						outfit_id: processed.outfit_id,
						summary,
					})
				);
				await persistIdentityRunArtifact({
					envName: env.ENV_NAME,
					artifact: buildIdentityRunArtifact({
						identity_run_id: identityRunId,
						envName: env.ENV_NAME,
						source: 'extract',
						user_id: userId,
						image_key: imageKey,
						outfit_id: processed.outfit_id,
						summary,
					}),
				});

				const requestUrl = new URL(request.url);
				const domain = requestUrl.host;

				// Full identity_probe (1024-d vector) is admin/eval only — never ship to the app.
				const includeProbe = Boolean(request.isAdmin);
				const enrichedItems = processed.items.map((item) => {
					const { identity_probe, ...rest } = item;
					return {
						...rest,
						isolated_image_url: getIsolatedItemUrl({
							domain,
							imageUrl,
							imageKey,
							boundingBox: item.bounding_box,
							dimensions: processed.extraction.image_dimensions,
						}),
						...(includeProbe && identity_probe ? { identity_probe } : {}),
					};
				});

				const enrichedPayload = {
					...processed.extraction,
					outfit_id: processed.outfit_id,
					items: enrichedItems,
				};

				return new Response(JSON.stringify(enrichedPayload), {
					headers: { 'Content-Type': 'application/json' },
					status: 200,
				});
			}
		);
	} catch (err) {
		logRouteError('extract_outfit_failed', err);
		if (err instanceof IdentityBusyError) {
			// Eval/admin sync extract only — production capture uses the queue (auto-retry ~30s).
			// Resolve HTTP never throws IdentityBusyError.
			return error(409, err.message);
		}
		if (err instanceof Error) {
			return error(400, err.message);
		}
		return error(500, 'Internal Server Error');
	}
};

export default extractOutfitHandler;
