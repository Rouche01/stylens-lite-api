import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { createTokenledgerService, TokenledgerServiceImpl } from '../src/services/tokenledger.svc';
import { runWithExecutionContext } from '../src/utils/executionContext';
import { createLogger } from '../src/utils/logger.utils';

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('createTokenledgerService', () => {
	it('returns null when URL or ingest secret is missing', () => {
		expect(
			createTokenledgerService({ TOKENLEDGER_URL: '', TOKENLEDGER_INGEST_SECRET: 'x', ENV_NAME: 'dev' } as Env)
		).toBeNull();
		expect(
			createTokenledgerService({
				TOKENLEDGER_URL: 'http://127.0.0.1:3000',
				TOKENLEDGER_INGEST_SECRET: '',
				ENV_NAME: 'dev',
			} as Env)
		).toBeNull();
		expect(
			createTokenledgerService({
				TOKENLEDGER_URL: 'http://127.0.0.1:3000',
				TOKENLEDGER_INGEST_SECRET: '   ',
				ENV_NAME: 'dev',
			} as Env)
		).toBeNull();
	});

	it('returns a service when both are set and strips trailing slash', async () => {
		const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
		vi.stubGlobal('fetch', fetchMock);

		const svc = createTokenledgerService({
			TOKENLEDGER_URL: 'http://127.0.0.1:3000/',
			TOKENLEDGER_INGEST_SECRET: 'secret',
			ENV_NAME: 'dev',
		} as Env);
		expect(svc).not.toBeNull();

		svc!.ingestFromResponse({
			adapter: 'anthropic',
			response: { id: 'msg_1', usage: { input_tokens: 1, output_tokens: 2 } },
			agent: 'classification',
		});

		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
		expect(fetchMock.mock.calls[0]![0]).toBe('http://127.0.0.1:3000/api/ingest/from-response');
	});
});

describe('TokenledgerServiceImpl', () => {
	const log = createLogger({ env: 'dev' });
	let fetchMock: ReturnType<typeof vi.fn>;
	let service: TokenledgerServiceImpl;

	beforeEach(() => {
		fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
		vi.stubGlobal('fetch', fetchMock);
		service = new TokenledgerServiceImpl('http://127.0.0.1:3000', 'test-secret', log);
	});

	it('ingestFromResponse posts adapter payload with stylens defaults', async () => {
		const response = { id: 'msg_abc', model: 'claude-sonnet-4', usage: { input_tokens: 10, output_tokens: 4 } };
		service.ingestFromResponse({
			adapter: 'anthropic',
			response,
			agent: 'classification',
			feature: 'style',
		});

		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
		const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
		expect(url).toBe('http://127.0.0.1:3000/api/ingest/from-response');
		expect(init.method).toBe('POST');
		expect((init.headers as Record<string, string>).Authorization).toBe('Bearer test-secret');
		expect(JSON.parse(init.body as string)).toEqual({
			adapter: 'anthropic',
			response,
			project: 'stylens',
			keyLabel: 'stylens',
			source: 'middleware',
			agent: 'classification',
			feature: 'style',
		});
	});

	it('ingestEvent posts hand-built spend to /api/ingest', async () => {
		service.ingestEvent({
			provider: 'openai',
			model: 'gpt-image-1',
			unitType: 'image',
			units: 1,
			feature: 'avatar',
			agent: 'avatar-twin',
			externalId: 'img_1',
		});

		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
		const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
		expect(url).toBe('http://127.0.0.1:3000/api/ingest');
		expect(JSON.parse(init.body as string)).toEqual({
			provider: 'openai',
			model: 'gpt-image-1',
			project: 'stylens',
			keyLabel: 'stylens',
			source: 'middleware',
			unitType: 'image',
			units: 1,
			externalId: 'img_1',
			agent: 'avatar-twin',
			feature: 'avatar',
		});
	});

	it('ingestEvent skips when provider or model is missing', async () => {
		service.ingestEvent({ provider: '', model: 'x' });
		service.ingestEvent({ provider: 'replicate', model: '  ' });
		await new Promise((r) => setTimeout(r, 20));
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('ingestFal posts Fal event via ingestEvent', async () => {
		service.ingestFal({
			model: 'fal-ai/sam2/image',
			feature: 'segment',
			agent: 'closet-garment-face',
			costUsd: 0.02,
			externalId: 'fal-req-1',
		});

		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
		const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
		expect(url).toBe('http://127.0.0.1:3000/api/ingest');
		expect(JSON.parse(init.body as string)).toEqual({
			provider: 'fal',
			model: 'fal-ai/sam2/image',
			project: 'stylens',
			keyLabel: 'stylens',
			source: 'middleware',
			unitType: 'image',
			units: 1,
			costUsd: 0.02,
			externalId: 'fal-req-1',
			agent: 'closet-garment-face',
			feature: 'segment',
		});
	});

	it('never throws when Tokenledger is down', async () => {
		fetchMock.mockRejectedValueOnce(new Error('connection refused'));
		expect(() =>
			service.ingestFromResponse({
				adapter: 'openrouter',
				response: { id: 'gen-1' },
				agent: 'style-analysis',
			})
		).not.toThrow();
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
	});

	it('never throws on non-2xx responses', async () => {
		fetchMock.mockResolvedValueOnce(new Response('nope', { status: 401 }));
		expect(() =>
			service.ingestFal({
				model: 'fal-ai/flux',
				feature: 'packshot',
			})
		).not.toThrow();
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
	});

	it('schedules via ambient waitUntil inside runWithExecutionContext', async () => {
		const waitUntil = vi.fn();

		runWithExecutionContext({ waitUntil }, () => {
			service.ingestFromResponse({
				adapter: 'openai',
				response: { id: 'chatcmpl-1' },
				agent: 'session-title',
			});
		});

		expect(waitUntil).toHaveBeenCalledOnce();
		await waitUntil.mock.calls[0]![0];
		expect(fetchMock).toHaveBeenCalledOnce();
	});

	it('uses explicit waitUntil override when provided', async () => {
		const ambientWaitUntil = vi.fn();
		const explicitWaitUntil = vi.fn();
		const customService = new TokenledgerServiceImpl('http://127.0.0.1:3000', 'test-secret', log, explicitWaitUntil);

		runWithExecutionContext({ waitUntil: ambientWaitUntil }, () => {
			customService.ingestFromResponse({
				adapter: 'openai',
				response: { id: 'chatcmpl-2' },
				agent: 'session-title',
			});
		});

		expect(explicitWaitUntil).toHaveBeenCalledOnce();
		expect(ambientWaitUntil).not.toHaveBeenCalled();
		await explicitWaitUntil.mock.calls[0]![0];
		expect(fetchMock).toHaveBeenCalledOnce();
	});
});
