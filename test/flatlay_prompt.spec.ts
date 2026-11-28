import { describe, expect, it } from 'vitest';
import { flatlayPromptForGarment, flatlayPromptForLabel } from '../src/services/segmentation';

describe('flatlayPromptForGarment', () => {
	it('locks appearance to the reference and treats label as type-only', () => {
		const prompt = flatlayPromptForGarment({ label: 'black baseball cap', color: 'sage green' });
		expect(prompt).toContain('black baseball cap');
		expect(prompt).toContain('reference image is the source of truth');
		expect(prompt).toContain('never recolor to match the name');
		expect(prompt).toContain('Do not invent logos, embroidery, graphics');
		expect(prompt).toContain('Extract color hint "sage green"');
		expect(prompt).toContain('prefer the pixels');
	});

	it('picks mint backdrop for dark colors and charcoal for light', () => {
		const dark = flatlayPromptForGarment({ label: 'navy jacket', color: 'navy' });
		expect(dark).toMatch(/solid seamless soft mint/i);
		expect(dark).not.toMatch(/#[0-9A-Fa-f]{3,8}/);
		const light = flatlayPromptForGarment({ label: 'white sneakers', color: 'white' });
		expect(light).toMatch(/charcoal-gray/i);
		expect(light).not.toMatch(/#[0-9A-Fa-f]{3,8}/);
	});

	it('uses mean luma over color for studio backdrop when decisive', () => {
		const mislabeledLight = flatlayPromptForGarment({
			label: 'tee',
			color: 'white',
			meanLuma: 40,
		});
		expect(mislabeledLight).toMatch(/soft mint/i);
		const mislabeledDark = flatlayPromptForGarment({
			label: 'tee',
			color: 'black',
			meanLuma: 200,
		});
		expect(mislabeledDark).toMatch(/charcoal-gray/i);
	});

	it('mid-band luma + beige picks charcoal backdrop wording', () => {
		const prompt = flatlayPromptForGarment({
			label: 'half-zip',
			color: 'beige',
			meanLuma: 139.2,
		});
		expect(prompt).toMatch(/charcoal-gray/i);
		expect(prompt).not.toMatch(/soft mint/i);
	});

	it('adds footwear silhouette rules', () => {
		const prompt = flatlayPromptForGarment({
			label: 'black boots',
			color: 'black',
			category: 'footwear',
			subcategory: 'boots',
		});
		expect(prompt).toContain('footwear (boots)');
		expect(prompt).toContain('do not invent a different style');
		expect(prompt).toContain('no Chelsea boot unless the reference is one');
	});

	it('adds accessory color/logo rules for caps', () => {
		const prompt = flatlayPromptForGarment({
			label: 'black baseball cap',
			color: 'olive',
			category: 'accessory',
			subcategory: 'cap',
		});
		expect(prompt).toContain('accessory (cap)');
		expect(prompt).toContain('never repaint the item to match a color word');
		expect(prompt).toContain('logo or embroidery');
		expect(prompt).toContain('pixel-faithful');
	});

	it('adds bottoms no-invent rules for jeans', () => {
		const prompt = flatlayPromptForGarment({
			label: 'jeans',
			color: 'light-blue',
			category: 'bottom',
			subcategory: 'jeans',
		});
		expect(prompt).toContain('bottom (jeans)');
		expect(prompt).toContain('Do not invent logos, wing graphics');
	});

	it('flatlayPromptForLabel remains a thin wrapper', () => {
		expect(flatlayPromptForLabel('cream sweater')).toBe(flatlayPromptForGarment({ label: 'cream sweater' }));
	});
});
