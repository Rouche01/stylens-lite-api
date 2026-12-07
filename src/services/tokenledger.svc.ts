import { Logger, createLogger, serializeError } from '../utils/logger.utils';

const DEFAULT_PROJECT = 'stylens';
const DEFAULT_KEY_LABEL = 'stylens';
const DEFAULT_SOURCE = 'middleware';

export type TokenledgerResponseAdapter = 'openai' | 'openrouter' | 'anthropic';

/** Matches Tokenledger contract unitType values used by this Worker. */
export type TokenledgerUnitType = 'tokens' | 'image' | 'request' | 'embed' | 'search';

export type TokenledgerFromResponseInput = {
	adapter: TokenledgerResponseAdapter;
	/** Raw provider response JSON (must include a stable `id` when available for idempotent upserts). */
	response: unknown;
	agent?: string;
	feature?: string;
	project?: string;
	keyLabel?: string;
	source?: string;
	/** When set, schedules the POST via `waitUntil` so the Worker stays alive. */
	ctx?: ExecutionContext;
};

/** Hand-built spend row for POST `/api/ingest` (Fal, images, embeds, …). */
export type TokenledgerEventIngestInput = {
	provider: string;
	model: string;
	/** e.g. grounding | segment | avatar | identity */
	feature?: string;
	agent?: string;
	costUsd?: number | null;
	units?: number | null;
	unitType?: TokenledgerUnitType;
	externalId?: string | null;
	occurredAt?: string;
	project?: string;
	keyLabel?: string;
	source?: string;
	ctx?: ExecutionContext;
};

/** Fal-specific alias; `ingestFal` always sets `provider: 'fal'`. */
export type TokenledgerFalIngestInput = Omit<TokenledgerEventIngestInput, 'provider'> & {
	unitType?: 'image' | 'request';
};

export type TokenledgerService = {
	/** Fire-and-forget POST `/api/ingest/from-response`. Never throws to the caller. */
	ingestFromResponse(input: TokenledgerFromResponseInput): void;
	/** Fire-and-forget POST `/api/ingest` for any provider unit spend. Never throws to the caller. */
	ingestEvent(input: TokenledgerEventIngestInput): void;
	/** Thin Fal wrapper around {@link ingestEvent}. */
	ingestFal(input: TokenledgerFalIngestInput): void;
};

export class TokenledgerServiceImpl implements TokenledgerService {
	constructor(
		private baseUrl: string,
		private ingestSecret: string,
		private log: Logger
	) {}

	ingestFromResponse(input: TokenledgerFromResponseInput): void {
		this.schedule(input.ctx, () => this.postFromResponse(input));
	}

	ingestEvent(input: TokenledgerEventIngestInput): void {
		this.schedule(input.ctx, () => this.postEvent(input));
	}

	ingestFal(input: TokenledgerFalIngestInput): void {
		this.ingestEvent({ ...input, provider: 'fal' });
	}

	private schedule(ctx: ExecutionContext | undefined, run: () => Promise<void>): void {
		const promise = run().catch((err) => {
			// Belt-and-suspenders: post* already catches; never reject into waitUntil.
			this.log.warn('tokenledger_ingest_unhandled', serializeError(err), err);
		});
		if (ctx?.waitUntil) {
			ctx.waitUntil(promise);
		}
	}

	private async postFromResponse(input: TokenledgerFromResponseInput): Promise<void> {
		const body = {
			adapter: input.adapter,
			response: input.response,
			project: input.project?.trim() || DEFAULT_PROJECT,
			keyLabel: input.keyLabel?.trim() || DEFAULT_KEY_LABEL,
			source: input.source?.trim() || DEFAULT_SOURCE,
			...(input.agent?.trim() ? { agent: input.agent.trim() } : {}),
			...(input.feature?.trim() ? { feature: input.feature.trim() } : {}),
		};

		await this.postJson('/api/ingest/from-response', body, {
			adapter: input.adapter,
			agent: body.agent,
			feature: body.feature,
		});
	}

	private async postEvent(input: TokenledgerEventIngestInput): Promise<void> {
		const provider = input.provider?.trim().toLowerCase();
		const model = input.model?.trim();
		if (!provider) {
			this.log.warn('tokenledger_event_ingest_skipped', { reason: 'missing_provider' });
			return;
		}
		if (!model) {
			this.log.warn('tokenledger_event_ingest_skipped', {
				reason: 'missing_model',
				provider,
			});
			return;
		}

		const body = {
			provider,
			model,
			project: input.project?.trim() || DEFAULT_PROJECT,
			keyLabel: input.keyLabel?.trim() || DEFAULT_KEY_LABEL,
			source: input.source?.trim() || DEFAULT_SOURCE,
			unitType: input.unitType ?? 'image',
			units: input.units ?? 1,
			...(input.costUsd != null ? { costUsd: input.costUsd } : {}),
			...(input.externalId?.trim() ? { externalId: input.externalId.trim() } : {}),
			...(input.occurredAt?.trim() ? { occurredAt: input.occurredAt.trim() } : {}),
			...(input.agent?.trim() ? { agent: input.agent.trim() } : {}),
			...(input.feature?.trim() ? { feature: input.feature.trim() } : {}),
		};

		await this.postJson('/api/ingest', body, {
			provider,
			model,
			agent: body.agent,
			feature: body.feature,
		});
	}

	private async postJson(path: string, body: unknown, logCtx: Record<string, string | undefined>): Promise<void> {
		const url = `${this.baseUrl}${path}`;
		try {
			const res = await fetch(url, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Authorization: `Bearer ${this.ingestSecret}`,
				},
				body: JSON.stringify(body),
			});
			if (!res.ok) {
				const snippet = (await res.text().catch(() => '')).slice(0, 200);
				this.log.warn('tokenledger_ingest_failed', {
					path,
					status: res.status,
					body_snippet: snippet || undefined,
					...logCtx,
				});
				return;
			}
			this.log.debug('tokenledger_ingest_ok', { path, ...logCtx });
		} catch (err) {
			this.log.warn('tokenledger_ingest_failed', { path, ...logCtx, ...serializeError(err) }, err);
		}
	}
}

/**
 * Soft-enable factory: returns null when URL or ingest secret are missing (local dogfood / prod off).
 */
export const createTokenledgerService = (env: Env, log?: Logger): TokenledgerService | null => {
	const baseUrl = env.TOKENLEDGER_URL?.trim().replace(/\/+$/, '');
	const ingestSecret = env.TOKENLEDGER_INGEST_SECRET?.trim();
	if (!baseUrl || !ingestSecret) {
		return null;
	}

	const logger = (log ?? createLogger({ env: env.ENV_NAME })).child({ service: 'tokenledger' });
	return new TokenledgerServiceImpl(baseUrl, ingestSecret, logger);
};
