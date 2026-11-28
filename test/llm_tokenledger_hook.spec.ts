import { describe, it, expect, vi, afterEach } from 'vitest';
import { ClaudeProvider } from '../src/services/llm/providers/claude.provider';
import { OpenAIProvider } from '../src/services/llm/providers/openai.provider';
import { tokenledgerAgentForUseCase } from '../src/services/llm.svc';
import { ModelUseCase } from '../src/services/model_config.svc';
import type { TokenledgerService } from '../src/services/tokenledger.svc';

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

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
});
