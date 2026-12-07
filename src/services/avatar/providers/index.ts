import { env } from 'cloudflare:workers';
import { createTokenledgerService, type TokenledgerService } from '../../tokenledger.svc';
import { AvatarImageProvider } from './base.provider';
import { OpenAIAvatarImageProvider } from './openai.provider';

export function createAvatarImageProvider(
	envBindings: Env = env,
	opts?: { tokenledger?: TokenledgerService | null }
): AvatarImageProvider {
	const name = (envBindings.AVATAR_IMAGE_PROVIDER || 'openai').toLowerCase();
	const tokenledger =
		opts?.tokenledger !== undefined ? opts.tokenledger : createTokenledgerService(envBindings);

	switch (name) {
		case 'openai':
			return new OpenAIAvatarImageProvider(
				envBindings.OPENAI_MODEL_ENDPOINT_URL,
				envBindings.OPENAI_MODEL_API_KEY,
				envBindings.OPENAI_IMAGE_MODEL_VERSION || 'gpt-image-1',
				tokenledger
			);
		default:
			throw new Error(`Unsupported AVATAR_IMAGE_PROVIDER: ${name}`);
	}
}

export type { AvatarImageProvider, GenerateTwinResult } from './base.provider';
export { AvatarImageError } from './base.provider';
export { OpenAIAvatarImageProvider } from './openai.provider';
