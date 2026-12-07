import { describe, it, expect, vi, afterEach } from 'vitest';
import { OpenAIAvatarImageProvider } from '../src/services/avatar/providers/openai.provider';
import { createAvatarImageProvider } from '../src/services/avatar/providers';
import type { TokenledgerService } from '../src/services/tokenledger.svc';

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

function tinyPngBuffer(): ArrayBuffer {
	const buffer = new ArrayBuffer(8);
	const view = new DataView(buffer);
	view.setUint32(0, 0x89504e47);
	view.setUint32(4, 0x0d0a1a0a);
	return buffer;
}

describe('OpenAIAvatarImageProvider Tokenledger', () => {
	it('ingests an image event after successful images/edits', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(
				async () =>
					new Response(
						JSON.stringify({
							id: 'img_edit_1',
							data: [{ b64_json: btoa('png') }],
						}),
						{ status: 200, headers: { 'Content-Type': 'application/json' } }
					)
			)
		);

		const ingestEvent = vi.fn();
		const tokenledger = {
			ingestEvent,
			ingestFromResponse: vi.fn(),
			ingestFal: vi.fn(),
		} as unknown as TokenledgerService;

		const provider = new OpenAIAvatarImageProvider(
			'https://api.openai.com/v1',
			'key',
			'gpt-image-1',
			tokenledger
		);

		const result = await provider.generateTwin(tinyPngBuffer());
		expect(result.model).toBe('gpt-image-1');
		expect(result.pngBytes.byteLength).toBeGreaterThan(0);
		expect(ingestEvent).toHaveBeenCalledOnce();
		expect(ingestEvent).toHaveBeenCalledWith({
			provider: 'openai',
			model: 'gpt-image-1',
			unitType: 'image',
			units: 1,
			agent: 'avatar-twin',
			feature: 'avatar',
			externalId: 'img_edit_1',
		});
	});

	it('skips ingest when tokenledger is not configured', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(
				async () =>
					new Response(JSON.stringify({ data: [{ b64_json: btoa('png') }] }), {
						status: 200,
						headers: { 'Content-Type': 'application/json' },
					})
			)
		);

		const provider = new OpenAIAvatarImageProvider('https://api.openai.com/v1', 'key', 'gpt-image-1', null);
		await expect(provider.generateTwin(tinyPngBuffer())).resolves.toBeTruthy();
	});

	it('createAvatarImageProvider soft-enables from env', () => {
		const ingestEvent = vi.fn();
		const tokenledger = {
			ingestEvent,
			ingestFromResponse: vi.fn(),
			ingestFal: vi.fn(),
		} as unknown as TokenledgerService;

		const provider = createAvatarImageProvider(
			{
				AVATAR_IMAGE_PROVIDER: 'openai',
				OPENAI_MODEL_ENDPOINT_URL: 'https://api.openai.com/v1',
				OPENAI_MODEL_API_KEY: 'key',
				OPENAI_IMAGE_MODEL_VERSION: 'gpt-image-1',
			} as Env,
			{ tokenledger }
		);

		expect(provider.name).toBe('openai');
		expect(provider.model).toBe('gpt-image-1');
	});
});
