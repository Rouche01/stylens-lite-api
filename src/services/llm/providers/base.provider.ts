import { LLMProviderInput, LLMProviderOutputContent, MessageEntry } from '../../../utils/types';
import type { TokenledgerService } from '../../tokenledger.svc';

/** Optional call-site spend ingest (Tokenledger). Soft-no-op when unset. */
export type LLMProviderIngestOpts = {
	tokenledger?: TokenledgerService | null;
	agent?: string;
	feature?: string;
};

export interface ILLMProvider {
	prepareMessagesForLLM(messages: MessageEntry[], imageFormat?: 'url' | 'base64'): Promise<LLMProviderInput>;

	generateResponse(params: {
		input: LLMProviderInput;
		format?: { type: 'json_schema' | 'text' | 'json_object'; name?: string; schema?: object };
		signal?: AbortSignal;
		model?: string;
	}): Promise<LLMProviderOutputContent[]>;

	generateStreamingResponse(params: {
		sessionId: string;
		input: LLMProviderInput;
		onComplete?: (completeStreamText: string) => Promise<void> | void;
		signal?: AbortSignal;
		model?: string;
		/** When set, Tokenledger ingest is scheduled via waitUntil. */
		ctx?: ExecutionContext;
	}): Promise<ReadableStream>;
}
