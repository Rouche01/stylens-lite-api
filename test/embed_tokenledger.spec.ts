import { describe, it, expect, vi, afterEach } from 'vitest';
import { JinaClipEmbedProvider } from '../src/services/identity/encode/providers/jina.provider';
import { DinoV3ReplicateEmbedProvider } from '../src/services/identity/encode/providers/replicate.provider';
import {
	DEFAULT_DINO_EMBED_MODEL,
	DEFAULT_DINO_EMBED_VERSION,
	VECTORIZE_INDEX_DIMENSIONS,
} from '../src/services/identity/encode/embed.types';
import type { TokenledgerService } from '../src/services/tokenledger.svc';

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

function unitVector(dims = VECTORIZE_INDEX_DIMENSIONS): number[] {
	const v = Array.from({ length: dims }, (_, i) => (i === 0 ? 1 : 0));
	return v;
}

function mockLedger() {
	const ingestEvent = vi.fn();
	const tokenledger = {
		ingestEvent,
		ingestFromResponse: vi.fn(),
		ingestFal: vi.fn(),
	} as unknown as TokenledgerService;
	return { ingestEvent, tokenledger };
}

describe('embed providers Tokenledger', () => {
	it('Replicate ingests once on final success with prediction id', async () => {
		const { ingestEvent, tokenledger } = mockLedger();
		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				new Response(
					JSON.stringify({
						id: 'pred_abc',
						status: 'succeeded',
						output: unitVector(),
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				)
			)
		);

		const provider = new DinoV3ReplicateEmbedProvider(
			'token',
			DEFAULT_DINO_EMBED_MODEL,
			DEFAULT_DINO_EMBED_VERSION,
			tokenledger
		);

		const result = await provider.embedImage({
			imageUrl: 'https://example.com/crop.jpg',
			imageBytes: new ArrayBuffer(0),
		});

		expect(result.dimensions).toBe(VECTORIZE_INDEX_DIMENSIONS);
		expect(ingestEvent).toHaveBeenCalledOnce();
		expect(ingestEvent).toHaveBeenCalledWith({
			provider: 'replicate',
			model: `${DEFAULT_DINO_EMBED_MODEL}:${DEFAULT_DINO_EMBED_VERSION}`,
			unitType: 'embed',
			units: 1,
			agent: 'closet-embed',
			feature: 'identity',
			externalId: 'pred_abc',
		});
	});

	it('Replicate does not ingest when soft-enable is off', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				new Response(
					JSON.stringify({
						id: 'pred_x',
						status: 'succeeded',
						output: unitVector(),
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				)
			)
		);

		const provider = new DinoV3ReplicateEmbedProvider('token', DEFAULT_DINO_EMBED_MODEL, DEFAULT_DINO_EMBED_VERSION, null);
		await expect(
			provider.embedImage({
				imageUrl: 'https://example.com/crop.jpg',
				imageBytes: new ArrayBuffer(0),
			})
		).resolves.toBeTruthy();
	});

	it('Jina ingests once on success', async () => {
		const { ingestEvent, tokenledger } = mockLedger();
		const vector = unitVector();
		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				new Response(
					JSON.stringify({
						id: 'emb_1',
						model: 'jina-clip-v2',
						data: [{ embedding: vector }],
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				)
			)
		);

		const provider = new JinaClipEmbedProvider('jina-key', 'jina-clip-v2', tokenledger);
		await provider.embedImage({
			imageUrl: 'https://example.com/crop.jpg',
			imageBytes: new ArrayBuffer(0),
		});

		expect(ingestEvent).toHaveBeenCalledOnce();
		expect(ingestEvent).toHaveBeenCalledWith({
			provider: 'jina',
			model: 'jina-clip-v2',
			unitType: 'embed',
			units: 1,
			agent: 'closet-embed',
			feature: 'identity',
			externalId: 'emb_1',
		});
	});
});
