import { env } from 'cloudflare:workers';
import { LLMContentItem, LLMInput, LLMProviderInput, LLMProviderOutputContent, MessageEntry } from '../utils/types';
import { waitForImages } from '../utils/r2.utils';
import { ModelUseCase, ModelConfigService, ModelProvider } from './model_config.svc';
import { ILLMProvider, type LLMProviderIngestOpts } from './llm/providers/base.provider';
import { OpenAIProvider } from './llm/providers/openai.provider';
import { ClaudeProvider } from './llm/providers/claude.provider';
import { createTokenledgerService, type TokenledgerService } from './tokenledger.svc';

/** Tokenledger `agent` tag for a model use case (call-site attribution). */
export function tokenledgerAgentForUseCase(useCase: ModelUseCase): string {
	switch (useCase) {
		case ModelUseCase.CLASSIFICATION:
			return 'classification';
		case ModelUseCase.STYLE_ANALYSIS:
			return 'style-analysis';
		case ModelUseCase.TITLE_GENERATION:
			return 'session-title';
		case ModelUseCase.OUTFIT_EXTRACTION:
			return 'outfit-extraction';
		case ModelUseCase.AVATAR_FRAMING:
			return 'avatar-framing';
		default: {
			const _exhaustive: never = useCase;
			return String(_exhaustive);
		}
	}
}

export class LLMService {
	constructor(
		private provider: ILLMProvider,
		private bucket?: R2Bucket
	) { }
	async generateResponse(
		input: LLMProviderInput,
		signal?: AbortSignal,
		format?: { type: 'json_schema' | 'text' | 'json_object'; name?: string; schema?: object },
		model?: string,
	): Promise<LLMProviderOutputContent[]> {
		return this.provider.generateResponse({ input, format, signal, model });
	}

	/**
	 * Normalizes provider-specific output blocks into a single text string.
	 * Handles both 'text' (Claude) and 'output_text' (OpenAI) block types.
	 */
	static extractText(content: LLMProviderOutputContent[]): string | null {
		const textBlock = content.find((item) => item.type === 'text' || item.type === 'output_text');
		return textBlock?.text ?? null;
	}

	/**
	 * Extracts and parses structured JSON from the provider-specific output blocks.
	 * Cleans markdown code block wrappers (e.g. ```json ... ```) if present.
	 */
	static extractJSON<T>(content: LLMProviderOutputContent[]): T | null {
		const text = this.extractText(content);
		if (!text) return null;

		let cleanedText = text.trim();
		if (cleanedText.startsWith('```')) {
			cleanedText = cleanedText
				.replace(/^```(?:json)?\n?/i, '')
				.replace(/\n?```$/, '')
				.trim();
		}

		try {
			return JSON.parse(cleanedText) as T;
		} catch (error) {
			console.error('Failed to parse structured JSON from LLM response:', error, '\nRaw response was:', text);
			return null;
		}
	}

	async generateStreamingResponse(
		sessionId: string,
		input: LLMProviderInput,
		onComplete?: (completeStreamText: string) => Promise<void> | void,
		signal?: AbortSignal,
		model?: string,
		ctx?: ExecutionContext,
	): Promise<ReadableStream> {
		return this.provider.generateStreamingResponse({ sessionId, input, onComplete, signal, model, ctx });
	}

	messageEntryToLLMInput(entry: MessageEntry): LLMInput {
		const content: Array<LLMContentItem> = [];

		if (entry.prompt) {
			content.push({ type: 'input_text' as const, text: entry.prompt });
		}

		if (entry.remoteImage) {
			content.push({ type: 'input_image' as const, image_url: entry.remoteImage.url });
		}

		if (entry.remoteImages && entry.remoteImages.length > 0) {
			for (const img of entry.remoteImages) {
				// Avoid duplication if the same image is in both
				if (!entry.remoteImage || entry.remoteImage.url !== img.url) {
					content.push({ type: 'input_image' as const, image_url: img.url });
				}
			}
		}

		return {
			role: 'user',
			content,
		};
	}

	// Convenience method for single message
	async generateAssistantResponse(userMessage: MessageEntry): Promise<any> {
		const preparedInput = await this.prepareMessagesForLLM([userMessage]);
		return this.generateResponse(preparedInput);
	}

	async prepareMessagesForLLM(messages: MessageEntry[], imageFormat: 'url' | 'base64' = 'url'): Promise<LLMProviderInput> {
		// 1. Collect all unique image keys for polling (common across providers)
		if (this.bucket) {
			const uniqueKeys = new Set<string>();
			for (const msg of messages) {
				if (msg.role === 'user') {
					if (msg.remoteImage?.key) uniqueKeys.add(msg.remoteImage.key);
					if (msg.remoteImages) {
						for (const img of msg.remoteImages) {
							if (img.key) uniqueKeys.add(img.key);
						}
					}
				}
			}

			if (uniqueKeys.size > 0) {
				await waitForImages(this.bucket, Array.from(uniqueKeys));
			}
		}

		// 2. Delegate provider-specific transformation
		return this.provider.prepareMessagesForLLM(messages, imageFormat);
	}
}

type LLMServiceOpts = Partial<{
	endpoint: string;
	apiKey: string;
	model: string;
	bucket: R2Bucket;
	useCase: ModelUseCase;
	provider: ModelProvider;
	/** Override Tokenledger agent tag (defaults from useCase). */
	agent: string;
	feature: string;
	/** Inject for tests; default soft-enables from env.TOKENLEDGER_*. */
	tokenledger: TokenledgerService | null;
}>;

export const createLLMService = (opts?: LLMServiceOpts): LLMService => {
	let endpoint = opts?.endpoint || env.OPENAI_MODEL_ENDPOINT_URL;
	let apiKey = opts?.apiKey || env.OPENAI_MODEL_API_KEY;
	let model = opts?.model || env.OPENAI_FAST_TASK_MODEL_VERSION;
	let bucket = opts?.bucket || env.OUTFIT_PHOTOS_BUCKET;
	let providerType = opts?.provider || ModelProvider.OPENAI;

	if (opts?.useCase) {
		const configService = new ModelConfigService(opts?.provider);
		const config = configService.getConfig(opts.useCase);
		endpoint = opts.endpoint ?? config.endpoint;
		apiKey = opts.apiKey ?? config.apiKey;
		model = opts.model ?? config.model;
		bucket = opts.bucket ?? config.bucket ?? env.OUTFIT_PHOTOS_BUCKET;
		providerType = config.provider;
	}

	const agent = opts?.agent ?? (opts?.useCase ? tokenledgerAgentForUseCase(opts.useCase) : undefined);
	const tokenledger = opts?.tokenledger !== undefined ? opts.tokenledger : createTokenledgerService(env);
	const ingest: LLMProviderIngestOpts | undefined =
		tokenledger || agent || opts?.feature
			? { tokenledger: tokenledger ?? null, agent, feature: opts?.feature }
			: undefined;

	const provider =
		providerType === ModelProvider.CLAUDE
			? new ClaudeProvider(endpoint, apiKey, model, ingest)
			: new OpenAIProvider(endpoint, apiKey, model, ingest);

	return new LLMService(provider, bucket);
};
