import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { ClaudeProvider } from '../src/services/llm/providers/claude.provider';
import { OpenAIProvider } from '../src/services/llm/providers/openai.provider';
import { tokenledgerAgentForUseCase } from '../src/services/llm.svc';
import { ModelUseCase } from '../src/services/model_config.svc';
import { TokenledgerServiceImpl, type TokenledgerService } from '../src/services/tokenledger.svc';
import { runWithExecutionContext } from '../src/utils/executionContext';
import { createLogger } from '../src/utils/logger.utils';

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

function sseResponse(events: unknown[]): Response {
	const body = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n';
	return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

async function drainStream(stream: ReadableStream): Promise<string> {
	const reader = stream.getReader();
	const decoder = new TextDecoder();
	let text = '';
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		text += decoder.decode(value, { stream: true });
	}
	return text;
}

describe('tokenledgerAgentForUseCase', () => {
	it('maps use cases to stable agent tags', () => {
		expect(tokenledgerAgentForUseCase(ModelUseCase.CLASSIFICATION)).toBe('classification');
		expect(tokenledgerAgentForUseCase(ModelUseCase.STYLE_ANALYSIS)).toBe('style-analysis');
		expect(tokenledgerAgentForUseCase(ModelUseCase.TITLE_GENERATION)).toBe('session-title');
		expect(tokenledgerAgentForUseCase(ModelUseCase.OUTFIT_EXTRACTION)).toBe('outfit-extraction');
		expect(tokenledgerAgentForUseCase(ModelUseCase.AVATAR_FRAMING)).toBe('avatar-framing');
	});
});

describe('LLM provider Tokenledger hook', () => {
	it('Claude generateResponse ingests raw Anthropic response on success', async () => {
		const claudeBody = {
			id: 'msg_test_1',
			type: 'message',
			role: 'assistant',
			content: [{ type: 'text', text: 'hello' }],
			model: 'claude-sonnet-4',
			stop_reason: 'end_turn',
			stop_sequence: null,
			usage: { input_tokens: 12, output_tokens: 3 },
		};
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response(JSON.stringify(claudeBody), { status: 200, headers: { 'Content-Type': 'application/json' } }))
		);

		const ingestFromResponse = vi.fn();
		const tokenledger = { ingestFromResponse, ingestFal: vi.fn() } as unknown as TokenledgerService;
		const provider = new ClaudeProvider('https://api.anthropic.com/v1', 'key', 'claude-sonnet-4', {
			tokenledger,
			agent: 'classification',
		});

		const content = await provider.generateResponse({
			input: { messages: [{ role: 'user', content: 'hi' }] },
		});

		expect(content).toEqual([{ type: 'text', text: 'hello' }]);
		expect(ingestFromResponse).toHaveBeenCalledOnce();
		expect(ingestFromResponse).toHaveBeenCalledWith({
			adapter: 'anthropic',
			response: claudeBody,
			agent: 'classification',
			feature: undefined,
		});
	});

	it('OpenAI generateResponse ingests raw response on success', async () => {
		const openAiBody = {
			id: 'resp_1',
			model: 'gpt-4.1-mini',
			output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok', annotations: [] }] }],
			usage: { input_tokens: 5, output_tokens: 2 },
		};
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response(JSON.stringify(openAiBody), { status: 200, headers: { 'Content-Type': 'application/json' } }))
		);

		const ingestFromResponse = vi.fn();
		const tokenledger = { ingestFromResponse, ingestFal: vi.fn() } as unknown as TokenledgerService;
		const provider = new OpenAIProvider('https://api.openai.com/v1', 'key', 'gpt-4.1-mini', {
			tokenledger,
			agent: 'session-title',
			feature: 'titles',
		});

		await provider.generateResponse({
			input: { messages: [{ role: 'user', content: [{ type: 'input_text', text: 'hi' }] }] },
		});

		expect(ingestFromResponse).toHaveBeenCalledWith({
			adapter: 'openai',
			response: openAiBody,
			agent: 'session-title',
			feature: 'titles',
		});
	});

	it('skips ingest when tokenledger is not configured', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(
				async () =>
					new Response(
						JSON.stringify({
							id: 'msg_x',
							type: 'message',
							role: 'assistant',
							content: [{ type: 'text', text: 'x' }],
							model: 'claude',
							stop_reason: 'end_turn',
							stop_sequence: null,
							usage: { input_tokens: 1, output_tokens: 1 },
						}),
						{ status: 200, headers: { 'Content-Type': 'application/json' } }
					)
			)
		);

		const provider = new ClaudeProvider('https://api.anthropic.com/v1', 'key', 'claude');
		await expect(
			provider.generateResponse({
				input: { messages: [{ role: 'user', content: 'hi' }] },
			})
		).resolves.toBeTruthy();
	});

	it('Claude generateStreamingResponse ingests assembled message on message_stop', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				sseResponse([
					{
						type: 'message_start',
						message: {
							id: 'msg_stream_1',
							type: 'message',
							role: 'assistant',
							content: [],
							model: 'claude-sonnet-4',
							stop_reason: null,
							usage: { input_tokens: 20, output_tokens: 0 },
						},
					},
					{
						type: 'content_block_delta',
						delta: { type: 'text_delta', text: 'hello' },
					},
					{
						type: 'message_delta',
						delta: { stop_reason: 'end_turn' },
						usage: { output_tokens: 4 },
					},
					{ type: 'message_stop' },
				])
			)
		);

		const ingestFromResponse = vi.fn();
		const tokenledger = { ingestFromResponse, ingestFal: vi.fn() } as unknown as TokenledgerService;
		const provider = new ClaudeProvider('https://api.anthropic.com/v1', 'key', 'claude-sonnet-4', {
			tokenledger,
			agent: 'style-analysis',
		});

		const stream = await provider.generateStreamingResponse({
			sessionId: 'sess_1',
			input: { messages: [{ role: 'user', content: 'hi' }] },
		});
		const text = await drainStream(stream);

		expect(text).toContain('hello');
		expect(ingestFromResponse).toHaveBeenCalledOnce();
		expect(ingestFromResponse).toHaveBeenCalledWith({
			adapter: 'anthropic',
			response: {
				id: 'msg_stream_1',
				type: 'message',
				role: 'assistant',
				content: [],
				model: 'claude-sonnet-4',
				stop_reason: 'end_turn',
				stop_sequence: null,
				usage: { input_tokens: 20, output_tokens: 4 },
			},
			agent: 'style-analysis',
			feature: undefined,
		});
	});

	it('Claude generateStreamingResponse skips ingest when stream ends without message_stop', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				sseResponse([
					{
						type: 'message_start',
						message: {
							id: 'msg_abort',
							type: 'message',
							role: 'assistant',
							content: [],
							model: 'claude-sonnet-4',
							stop_reason: null,
							usage: { input_tokens: 5, output_tokens: 0 },
						},
					},
					{
						type: 'content_block_delta',
						delta: { type: 'text_delta', text: 'partial' },
					},
				])
			)
		);

		const ingestFromResponse = vi.fn();
		const tokenledger = { ingestFromResponse, ingestFal: vi.fn() } as unknown as TokenledgerService;
		const provider = new ClaudeProvider('https://api.anthropic.com/v1', 'key', 'claude-sonnet-4', {
			tokenledger,
			agent: 'style-analysis',
		});

		const stream = await provider.generateStreamingResponse({
			sessionId: 'sess_abort',
			input: { messages: [{ role: 'user', content: 'hi' }] },
		});
		await drainStream(stream);

		expect(ingestFromResponse).not.toHaveBeenCalled();
	});

	it('OpenAI generateStreamingResponse ingests response.completed payload', async () => {
		const completedResponse = {
			id: 'resp_stream_1',
			model: 'gpt-4.1-mini',
			usage: { input_tokens: 8, output_tokens: 3 },
			output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok', annotations: [] }] }],
		};
		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				sseResponse([
					{ type: 'response.output_text.delta', delta: 'ok' },
					{ type: 'response.output_text.done' },
					{ type: 'response.completed', response: completedResponse },
				])
			)
		);

		const ingestFromResponse = vi.fn();
		const tokenledger = { ingestFromResponse, ingestFal: vi.fn() } as unknown as TokenledgerService;
		const provider = new OpenAIProvider('https://api.openai.com/v1', 'key', 'gpt-4.1-mini', {
			tokenledger,
			agent: 'style-analysis',
			feature: 'stream',
		});

		const stream = await provider.generateStreamingResponse({
			sessionId: 'sess_oai',
			input: { messages: [{ role: 'user', content: [{ type: 'input_text', text: 'hi' }] }] },
		});
		await drainStream(stream);

		expect(ingestFromResponse).toHaveBeenCalledOnce();
		expect(ingestFromResponse).toHaveBeenCalledWith({
			adapter: 'openai',
			response: completedResponse,
			agent: 'style-analysis',
			feature: 'stream',
		});
	});

	it('streaming ingest schedules via ambient ExecutionContext when drained after runWithExecutionContext returns', async () => {
		const completedResponse = {
			id: 'resp_stream_als',
			model: 'gpt-4.1-mini',
			usage: { input_tokens: 6, output_tokens: 2 },
			output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok', annotations: [] }] }],
		};
		const ingestCalls: Array<{ url: string; body: unknown }> = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
				if (url.includes('/api/ingest/from-response')) {
					await new Promise((r) => setTimeout(r, 15));
					ingestCalls.push({ url, body: JSON.parse(String(init?.body ?? '{}')) });
					return new Response(JSON.stringify({ ok: true }), { status: 200 });
				}
				return sseResponse([
					{ type: 'response.output_text.delta', delta: 'ok' },
					{ type: 'response.output_text.done' },
					{ type: 'response.completed', response: completedResponse },
				]);
			})
		);

		const ctx = createExecutionContext();
		const tokenledger = new TokenledgerServiceImpl('http://127.0.0.1:3000', 'test-secret', createLogger({ env: 'dev' }));
		const provider = new OpenAIProvider('https://api.openai.com/v1', 'key', 'gpt-4.1-mini', {
			tokenledger,
			agent: 'style-analysis',
			feature: 'stream',
		});

		const stream = await runWithExecutionContext(ctx, () =>
			provider.generateStreamingResponse({
				sessionId: 'sess_als',
				input: { messages: [{ role: 'user', content: [{ type: 'input_text', text: 'hi' }] }] },
			})
		);

		await drainStream(stream);
		await waitOnExecutionContext(ctx);

		expect(ingestCalls).toHaveLength(1);
		expect(ingestCalls[0]!.body).toMatchObject({
			adapter: 'openai',
			agent: 'style-analysis',
			feature: 'stream',
			response: completedResponse,
		});
	});
});
