import { describe, expect, it } from 'vitest';
import {
	CLOSET_MATCH_GET_COLUMNS,
	CLOSET_MATCH_LIST_COLUMNS,
	parseClosetMatchProbeEmbed,
	serializeClosetMatchProbeEmbed,
	type ClosetMatchProbeEmbed,
} from '../src/db/closet';
import {
	closetMatchProbeFromPrepared,
	identityProbeFromPrepared,
	preparedFromProbeEmbed,
} from '../src/services/identity/encode/probeEmbed';
import { pendingClosetMatchClientPayload } from '../src/routes/closet/handlers/pendingClosetMatchPayload';
import { IDENTITY_ENCODER, VECTORIZE_INDEX_DIMENSIONS } from '../src/services/identity/encode/embed.types';
import type { PreparedClosetCrop } from '../src/services/identity/encode/cropEncoder';

const PROBE: ClosetMatchProbeEmbed = {
	encoder: 'dinov3-cls-v1',
	dimensions: 4,
	vector: [0.1, 0.2, 0.3, 0.4],
	crop_color: { h: 40, s: 0.2, l: 0.5 },
	crop_blur_hash: 'LEHV6nWB2yk8pyo0adR*.7kCMdnj',
};

describe('closet match probe_embed', () => {
	it('round-trips a valid probe', () => {
		expect(parseClosetMatchProbeEmbed(serializeClosetMatchProbeEmbed(PROBE))).toEqual(PROBE);
	});

	it('returns null for missing, empty, or corrupt blobs', () => {
		expect(parseClosetMatchProbeEmbed(null)).toBeNull();
		expect(parseClosetMatchProbeEmbed('')).toBeNull();
		expect(parseClosetMatchProbeEmbed('not-json')).toBeNull();
		expect(parseClosetMatchProbeEmbed(JSON.stringify({ encoder: 'dinov3-cls-v1' }))).toBeNull();
	});

	it('rejects a vector whose length does not match dimensions', () => {
		expect(
			parseClosetMatchProbeEmbed(
				serializeClosetMatchProbeEmbed({ ...PROBE, dimensions: 8 })
			)
		).toBeNull();
	});

	it('list SELECT omits full probe_embed blob; get SELECT includes it', () => {
		// List json_extracts crop_color only — never selects the vector column as m.probe_embed.
		const listLines = CLOSET_MATCH_LIST_COLUMNS.split('\n').map((line) => line.trim());
		expect(listLines.some((line) => line.startsWith('json_extract(m.probe_embed'))).toBe(true);
		expect(listLines).not.toContain('m.probe_embed');
		expect(CLOSET_MATCH_GET_COLUMNS).toMatch(/^\s*m\.probe_embed\s*$/m);
	});
});

describe('closetMatchProbeFromPrepared', () => {
	const prepared: PreparedClosetCrop = {
		model: 'dino',
		dimensions: 4,
		index_dimensions: 4,
		matches_index: true,
		vector_preview: [],
		crop_image_key: 'scratch.jpg',
		crop_image_url: 'https://scratch',
		crop_width: 10,
		crop_height: 10,
		source_image_key: 'users/u1/a.jpg',
		crop_color: { h: 1, s: 0.2, l: 0.3 },
		crop_blur_hash: 'LEHV6nWB2yk8pyo0adR*.7kCMdnj',
		vector: [0.1, 0.2, 0.3, 0.4],
	};

	it('pins IDENTITY_ENCODER and omits scratch R2 keys', () => {
		expect(closetMatchProbeFromPrepared(prepared)).toEqual({
			encoder: 'dinov3-cls-v1',
			dimensions: 4,
			vector: prepared.vector,
			crop_color: prepared.crop_color,
			crop_blur_hash: prepared.crop_blur_hash,
		});
	});

	it('returns null when vector length does not match dimensions', () => {
		expect(closetMatchProbeFromPrepared({ ...prepared, dimensions: 8 })).toBeNull();
		expect(closetMatchProbeFromPrepared({ ...prepared, vector: [] })).toBeNull();
	});
});

describe('identityProbeFromPrepared', () => {
	const prepared: PreparedClosetCrop = {
		model: 'noah-bjorner/dinov3',
		dimensions: 4,
		index_dimensions: 4,
		matches_index: true,
		vector_preview: [0.1],
		crop_image_key: 'identity/scratch/crop-1.jpg',
		crop_image_url: 'https://signed.example/crop',
		crop_width: 64,
		crop_height: 48,
		source_image_key: 'users/u1/a.jpg',
		crop_color: { h: 12, s: 0.4, l: 0.2 },
		crop_blur_hash: 'LEHV6nWB2yk8pyo0adR*.7kCMdnj',
		vector: [0.1, 0.2, 0.3, 0.4],
	};

	it('keeps crop keys and the full vector for smoke/replay', () => {
		expect(identityProbeFromPrepared(prepared)).toEqual({
			encoder: 'dinov3-cls-v1',
			model: prepared.model,
			dimensions: 4,
			vector: prepared.vector,
			crop_color: prepared.crop_color,
			crop_blur_hash: prepared.crop_blur_hash,
			crop_image_key: prepared.crop_image_key,
			crop_image_url: prepared.crop_image_url,
			crop_width: 64,
			crop_height: 48,
			source_image_key: prepared.source_image_key,
		});
	});

	it('returns null when the D1 probe would also be null', () => {
		expect(identityProbeFromPrepared({ ...prepared, vector: [] })).toBeNull();
	});
});

describe('preparedFromProbeEmbed', () => {
	const current: ClosetMatchProbeEmbed = {
		encoder: IDENTITY_ENCODER,
		dimensions: VECTORIZE_INDEX_DIMENSIONS,
		vector: Array(VECTORIZE_INDEX_DIMENSIONS).fill(0.1),
		crop_color: { h: 40, s: 0.2, l: 0.5 },
		crop_blur_hash: 'LEHV6nWB2yk8pyo0adR*.7kCMdnj',
	};

	it('hydrates a current-encoder probe', () => {
		const prepared = preparedFromProbeEmbed(current, 'users/u1/test.jpg');
		expect(prepared?.model).toBe(IDENTITY_ENCODER);
		expect(prepared?.dimensions).toBe(VECTORIZE_INDEX_DIMENSIONS);
		expect(prepared?.vector).toHaveLength(VECTORIZE_INDEX_DIMENSIONS);
		expect(prepared?.source_image_key).toBe('users/u1/test.jpg');
	});

	it('returns null for missing or stale probes so resolve can fall back', () => {
		expect(preparedFromProbeEmbed(null)).toBeNull();
		expect(preparedFromProbeEmbed({ ...current, encoder: 'jina-clip-v2' })).toBeNull();
		expect(preparedFromProbeEmbed({ ...current, dimensions: 4, vector: [0.1, 0.2, 0.3, 0.4] })).toBeNull();
	});
});

describe('pending closet match client JSON', () => {
	it('does not expose probe_embed or the vector blob', () => {
		const payload = pendingClosetMatchClientPayload(
			{
				id: 'match-1',
				user_id: 'u1',
				outfit_id: 'outfit-1',
				candidate_closet_item_id: 'c1',
				bounding_box: { x: 20, y: 15, width: 40, height: 35 },
				confidence: 'high',
				extract_snapshot: {
					label: 'olive shirt',
					category: 'top',
					subcategory: 'shirt',
					color: 'olive',
					pattern: 'solid',
					styleTags: [],
				},
				score: 0.77,
				cosine: 0.96,
				color_distance: 0.03,
				band: 'ask',
				status: 'pending',
				created_at: 1,
				resolved_at: null,
				resolved_closet_item_id: null,
				probe_embed: {
					encoder: IDENTITY_ENCODER,
					dimensions: VECTORIZE_INDEX_DIMENSIONS,
					vector: Array(VECTORIZE_INDEX_DIMENSIONS).fill(0.1),
					crop_color: null,
					crop_blur_hash: null,
				},
				probe_crop_color: null,
				outfit_image_key: 'users/u1/test.jpg',
				outfit_original_image_url: 'https://img/test.jpg',
			},
			{
				probeOriginalUrl: 'https://signed/probe.jpg',
				candidateDetails: null,
			}
		);

		const json = JSON.stringify(payload);
		expect(payload).not.toHaveProperty('probe_embed');
		expect(payload.probe).not.toHaveProperty('vector');
		expect(json).not.toContain('probe_embed');
		expect(json).not.toContain('"vector"');
		expect(payload.probe).toMatchObject({
			label: 'olive shirt',
			extract_label: 'olive shirt',
			color: 'olive',
			extract_color: 'olive',
			appearance_outcome: 'keep',
			category: 'top',
			image_key: 'users/u1/test.jpg',
			bounding_box: { x: 20, y: 15, width: 40, height: 35 },
		});
	});

	it('exposes hygiened provisional probe label/color for new/compare framing', () => {
		const payload = pendingClosetMatchClientPayload(
			{
				id: 'match-2',
				user_id: 'u1',
				outfit_id: 'outfit-1',
				candidate_closet_item_id: 'c1',
				bounding_box: { x: 20, y: 10, width: 30, height: 20 },
				confidence: 'high',
				extract_snapshot: {
					label: 'black baseball cap',
					category: 'accessory',
					subcategory: 'hat',
					color: 'black',
					pattern: 'solid',
					styleTags: [],
				},
				score: 0.7,
				cosine: 0.9,
				color_distance: 0.1,
				band: 'ask',
				status: 'pending',
				created_at: 1,
				resolved_at: null,
				resolved_closet_item_id: null,
				probe_embed: null,
				probe_crop_color: { h: 90, s: 0.32, l: 0.45 },
				outfit_image_key: 'users/u1/cap.jpg',
				outfit_original_image_url: 'https://img/cap.jpg',
			},
			{ candidateDetails: null }
		);

		expect(payload.probe.extract_label).toBe('black baseball cap');
		expect(payload.probe.extract_color).toBe('black');
		expect(payload.probe.label.toLowerCase()).not.toContain('black');
		expect(payload.probe.color.toLowerCase()).not.toBe('black');
		expect(payload.probe.appearance_outcome).toBe('rename');
		expect(payload.probe.label).toMatch(/baseball cap/i);
	});

	it('Same-as copy uses candidate D1 label/color, not this-crop provisional', () => {
		const payload = pendingClosetMatchClientPayload(
			{
				id: 'match-3',
				user_id: 'u1',
				outfit_id: 'outfit-1',
				candidate_closet_item_id: 'c-sneakers',
				bounding_box: { x: 20, y: 10, width: 30, height: 20 },
				confidence: 'high',
				extract_snapshot: {
					label: 'orange sneakers',
					category: 'footwear',
					subcategory: 'sneakers',
					color: 'orange',
					pattern: 'solid',
					styleTags: [],
				},
				score: 0.8,
				cosine: 0.92,
				color_distance: 0.05,
				band: 'ask',
				status: 'pending',
				created_at: 1,
				resolved_at: null,
				resolved_closet_item_id: null,
				probe_embed: null,
				probe_crop_color: { h: 32, s: 0.5, l: 0.51 },
				outfit_image_key: 'users/u1/sneakers.jpg',
				outfit_original_image_url: 'https://img/sneakers.jpg',
			},
			{
				candidateDetails: {
					id: 'c-sneakers',
					user_id: 'u1',
					label: 'brown sneakers',
					category: 'footwear',
					subcategory: 'sneakers',
					color: 'brown',
					pattern: 'solid',
					style_tags: [],
					image_key: 'users/u1/closet/c-sneakers.jpg',
					original_image_url: null,
					bounding_box: { x: 10, y: 10, width: 40, height: 40 },
					created_at: 1,
					updated_at: 1,
				} as any,
			}
		);

		expect(payload.candidate.label).toBe('brown sneakers');
		expect(payload.candidate.color).toBe('brown');
		// Probe may still describe this crop; Flutter must not use it for “Same as …?”.
		expect(payload.probe.label).toBeTruthy();
		expect(payload.candidate.label).not.toBe(payload.probe.extract_label);
	});
});
