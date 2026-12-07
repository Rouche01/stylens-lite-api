import { describe, expect, it } from 'vitest';
import {
	PACKSHOT_BG_FOR_DARK_GARMENT,
	PACKSHOT_BG_FOR_LIGHT_GARMENT,
	isLightGarmentForPackshotBg,
	resolvePackshotStudioBackground,
} from '../src/utils/packshot_background';

describe('packshot studio background', () => {
	it('uses mint for dark garments (default / black / burgundy)', () => {
		expect(resolvePackshotStudioBackground({ color: 'black' }).hex).toBe(PACKSHOT_BG_FOR_DARK_GARMENT);
		expect(resolvePackshotStudioBackground({ color: 'burgundy' }).hex).toBe(PACKSHOT_BG_FOR_DARK_GARMENT);
		expect(resolvePackshotStudioBackground({}).hex).toBe(PACKSHOT_BG_FOR_DARK_GARMENT);
		expect(resolvePackshotStudioBackground({ color: 'black' }).backdrop).toBe('light');
	});

	it('uses charcoal for light garments (white / cream / light-blue)', () => {
		expect(resolvePackshotStudioBackground({ color: 'white' }).hex).toBe(PACKSHOT_BG_FOR_LIGHT_GARMENT);
		expect(resolvePackshotStudioBackground({ color: 'cream' }).hex).toBe(PACKSHOT_BG_FOR_LIGHT_GARMENT);
		expect(resolvePackshotStudioBackground({ color: 'light-blue' }).hex).toBe(PACKSHOT_BG_FOR_LIGHT_GARMENT);
		expect(resolvePackshotStudioBackground({ color: 'white' }).backdrop).toBe('dark');
	});

	it('prefers mean luma over ambiguous color words', () => {
		expect(isLightGarmentForPackshotBg({ meanLuma: 200 })).toBe(true);
		expect(isLightGarmentForPackshotBg({ meanLuma: 40 })).toBe(false);
		expect(resolvePackshotStudioBackground({ color: 'gray', meanLuma: 180 }).hex).toBe(
			PACKSHOT_BG_FOR_LIGHT_GARMENT
		);
	});

	it('mean luma overrides mislabeled extract colors when decisive', () => {
		// Extract said white but fabric is dark → mint
		expect(resolvePackshotStudioBackground({ color: 'white', meanLuma: 45 }).hex).toBe(
			PACKSHOT_BG_FOR_DARK_GARMENT
		);
		// Extract said black but fabric is cream → charcoal
		expect(resolvePackshotStudioBackground({ color: 'black', meanLuma: 190 }).hex).toBe(
			PACKSHOT_BG_FOR_LIGHT_GARMENT
		);
	});

	it('mid-band luma consults light color labels (beige / light-blue)', () => {
		expect(resolvePackshotStudioBackground({ color: 'beige', meanLuma: 139.2 }).hex).toBe(
			PACKSHOT_BG_FOR_LIGHT_GARMENT
		);
		expect(resolvePackshotStudioBackground({ color: 'light-blue', meanLuma: 120 }).hex).toBe(
			PACKSHOT_BG_FOR_LIGHT_GARMENT
		);
		// Mid-band gray with no light cue → mint
		expect(resolvePackshotStudioBackground({ color: 'gray', meanLuma: 105.9 }).hex).toBe(
			PACKSHOT_BG_FOR_DARK_GARMENT
		);
	});

	it('mid-tone / conflicting color labels default to dark-garment mint without luma', () => {
		expect(resolvePackshotStudioBackground({ color: 'gray' }).hex).toBe(PACKSHOT_BG_FOR_DARK_GARMENT);
		expect(resolvePackshotStudioBackground({ color: 'pink' }).hex).toBe(PACKSHOT_BG_FOR_DARK_GARMENT);
		expect(resolvePackshotStudioBackground({ color: 'dark cream' }).hex).toBe(PACKSHOT_BG_FOR_DARK_GARMENT);
	});

	it('prompt clauses name mint/charcoal without hex (models paint codes into pixels)', () => {
		const dark = resolvePackshotStudioBackground({ color: 'navy' });
		expect(dark.hex).toBe(PACKSHOT_BG_FOR_DARK_GARMENT);
		expect(dark.promptClause).not.toMatch(/#[0-9A-Fa-f]{3,8}/);
		expect(dark.promptClause).toMatch(/soft mint/i);
		expect(dark.promptClause).toMatch(/no floor\/wall seam/i);
		expect(dark.promptClause).toMatch(/hex codes/i);
		const light = resolvePackshotStudioBackground({ color: 'white' });
		expect(light.hex).toBe(PACKSHOT_BG_FOR_LIGHT_GARMENT);
		expect(light.promptClause).not.toMatch(/#[0-9A-Fa-f]{3,8}/);
		expect(light.promptClause).toMatch(/charcoal/i);
	});
});
