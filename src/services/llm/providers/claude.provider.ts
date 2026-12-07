import { ClaudeContentBlock, ClaudeImageBlock, ClaudeLLMInput, ClaudeLLMResponse, ClaudeMessage, ClaudeSystemPrompt, LLMProviderOutputContent, MessageEntry } from '../../../utils/types';
import { fetchImageAsBase64, regenerateSignedUrl } from '../../../utils/assets.utils';
import { ILLMProvider, type LLMProviderIngestOpts } from './base.provider';
import { handleSSEStream } from '../../../utils/llm_stream.utils';

export class ClaudeProvider implements ILLMProvider {
	constructor(
		private endpoint: string,
		private apiKey: string,
		private model: string,
		private ingest?: LLMProviderIngestOpts
	) { }

	private async processImage(imgUrl: string, imageFormat: 'url' | 'base64'): Promise<ClaudeImageBlock> {

		if (imageFormat === 'base64') {
			try {
				const { base64, mediaType } = await fetchImageAsBase64(imgUrl);
				return {
					type: 'image',
					source: {
						type: 'base64',
						media_type: mediaType as any,
						data: base64,
					}
				};
			} catch (e) {
				console.error('Error fetching image for base64 conversion, falling back to url', e);
			}
		}

		const freshSignedUrl = await regenerateSignedUrl(imgUrl);
		return {
			type: 'image',
			source: {
				type: 'url',
				url: freshSignedUrl,
			}
		};
	}

	async prepareMessagesForLLM(messages: MessageEntry[], imageFormat: 'url' | 'base64' = 'url'): Promise<ClaudeLLMInput> {
		const processedMessages: ClaudeMessage[] = [];
		let systemPrompt: ClaudeSystemPrompt | undefined = undefined;

		for (const message of messages) {
			if (message.role === 'system') {
				// Claude uses a separate system parameter
				if (message.prompt) {
					systemPrompt = message.prompt;
				}
				continue;
			}

			const role = message.role === 'user' ? 'user' : 'assistant';
			const content: ClaudeContentBlock[] = [];

			if (message.prompt) {
				content.push({ type: 'text', text: message.prompt });
			}

			// Handle images
			const images = [
				...(message.remoteImage ? [message.remoteImage] : []),
				...(message.remoteImages || [])
			];

			// Deduplicate if necessary (though remoteImages should already be clean)
			const uniqueImages = Array.from(new Map(images.map(img => [img.url, img])).values());

			for (const img of uniqueImages) {
				const imageBlock = await this.processImage(img.url, imageFormat);
				content.push(imageBlock);
			}

			processedMessages.push({
				role,
				content: content.length === 1 && content[0].type === 'text' ? (content[0] as any).text : content,
			});
		}

		return {
			messages: processedMessages,
			system: systemPrompt,
		};
	}

	private getBaseHeaders() {
		return {
			'Content-Type': 'application/json',
			'x-api-key': this.apiKey,
			'anthropic-version': '2023-06-01',
		};
	}

	async generateResponse(params: {
		input: ClaudeLLMInput;
		format?: { type: 'json_schema' | 'text' | 'json_object'; name?: string; schema?: object };
		signal?: AbortSignal;
		model?: string;
	}): Promise<LLMProviderOutputContent[]> {
		const { input, format, signal, model } = params;
		const response = await fetch(`${this.endpoint}/messages`, {
			method: 'POST',
			headers: this.getBaseHeaders(),
			body: JSON.stringify({
				model: model || this.model,
				messages: input.messages,
				system: input.system,
				max_tokens: 1024,
				...(format?.type === 'json_schema' ? {
					output_config: {
						format: {
							type: 'json_schema',
							schema: format.schema
						}
					}
				} : {})
			}),
			signal,
		});

		if (!response.ok) {
			const errorData = await response.json().catch(() => ({}));
			const errorMessage = (errorData as any)?.error?.message ?? `LLM API error: ${response.status} ${response.statusText}`;
			throw new Error(errorMessage);
		}


		const data: ClaudeLLMResponse = await response.json();
		this.ingest?.tokenledger?.ingestFromResponse({
			adapter: 'anthropic',
			response: data,
			agent: this.ingest.agent,
			feature: this.ingest.feature,
		});
		return data.content || [];
	}

	async generateStreamingResponse(params: {
		sessionId: string;
		input: ClaudeLLMInput;
		onComplete?: (completeStreamText: string) => Promise<void> | void;
		signal?: AbortSignal;
		model?: string;
		ctx?: ExecutionContext;
	}): Promise<ReadableStream> {
		const { sessionId, input, onComplete, signal, model, ctx } = params;
		const requestBody = {
			max_tokens: 1024,
			model: model || this.model,
			messages: input.messages,
			system: input.system,
			stream: true,
		};

		const response = await fetch(`${this.endpoint}/messages`, {
			method: 'POST',
			headers: this.getBaseHeaders(),
			body: JSON.stringify(requestBody),
			signal
		});

		if (!response.ok) {
			const errorText = await response.text().catch(() => 'Unknown error');
			throw new Error(errorText || `LLM API error: ${response.status} ${response.statusText}`);
		}

		/** Assembled Anthropic message object for Tokenledger from-response. */
		let assembled: Record<string, unknown> | null = null;

		return handleSSEStream({
			response,
			sessionId,
			onComplete,
			signal,
			onIngest: (payload) => {
				this.ingest?.tokenledger?.ingestFromResponse({
					adapter: 'anthropic',
					response: payload,
					agent: this.ingest.agent,
					feature: this.ingest.feature,
					ctx,
				});
			},
			parser: (raw) => {
				const parsed = raw as {
					type?: string;
					message?: {
						id?: string;
						role?: string;
						model?: string;
						stop_reason?: string | null;
						usage?: { input_tokens?: number; output_tokens?: number };
					};
					delta?: { type?: string; text?: string; stop_reason?: string | null };
					usage?: { input_tokens?: number; output_tokens?: number };
				};

				if (parsed.type === 'message_start' && parsed.message) {
					const usage = parsed.message.usage ?? {};
					assembled = {
						id: parsed.message.id,
						type: 'message',
						role: parsed.message.role ?? 'assistant',
						content: [],
						model: parsed.message.model ?? model ?? this.model,
						stop_reason: parsed.message.stop_reason ?? null,
						stop_sequence: null,
						usage: {
							input_tokens: usage.input_tokens ?? 0,
							output_tokens: usage.output_tokens ?? 0,
						},
					};
				}

				if (parsed.type === 'message_delta' && assembled) {
					const usage = (assembled.usage as Record<string, number>) ?? {};
					if (parsed.usage) {
						assembled.usage = {
							...usage,
							...(parsed.usage.input_tokens != null ? { input_tokens: parsed.usage.input_tokens } : {}),
							...(parsed.usage.output_tokens != null ? { output_tokens: parsed.usage.output_tokens } : {}),
						};
					}
					if (parsed.delta?.stop_reason !== undefined) {
						assembled.stop_reason = parsed.delta.stop_reason;
					}
				}

				const isDone = parsed.type === 'message_stop';
				const usage = assembled?.usage as { input_tokens?: number; output_tokens?: number } | undefined;
				const hasUsage =
					usage != null && (typeof usage.input_tokens === 'number' || typeof usage.output_tokens === 'number');

				return {
					delta:
						parsed.type === 'content_block_delta' && parsed.delta?.type === 'text_delta'
							? parsed.delta.text
							: undefined,
					isDone,
					ingestPayload: isDone && assembled && hasUsage ? assembled : undefined,
				};
			},
		});
	}
}
