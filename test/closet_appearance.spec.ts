import { describe, expect, it } from 'vitest';
import {
	closetTypePhrase,
	extractColorConflictsWithCrop,
	hslToPrimaryColorWord,
	reconcileClosetAppearance,
	stripColorWordsFromLabel,
} from '../src/utils/closet_appearance';

describe('closet appearance', () => {
	it('strips color words from extract labels', () => {
		expect(stripColorWordsFromLabel('black baseball cap')).toBe('baseball cap');
		expect(stripColorWordsFromLabel('light blue jeans')).toBe('jeans');
	});

	it('maps accessory hats to baseball cap type', () => {
		expect(
			closetTypePhrase({
				label: 'black baseball cap',
				category: 'accessory',
				subcategory: 'hat',
			})
		).toBe('baseball cap');
	});

	it('detects black extract vs olive crop conflict', () => {
		const olive = { h: 85, s: 0.35, l: 0.42 };
		expect(extractColorConflictsWithCrop('black', olive)).toBe(true);
		expect(extractColorConflictsWithCrop('black', { h: 0, s: 0.05, l: 0.12 })).toBe(false);
	});

	it('reconciles olive cap labeled black', () => {
		const out = reconcileClosetAppearance({
			label: 'black baseball cap',
			color: 'black',
			category: 'accessory',
			subcategory: 'hat',
			cropColor: { h: 90, s: 0.32, l: 0.45 },
		});
		expect(out.reconciled).toBe(true);
		expect(out.typeLabel).toBe('baseball cap');
		expect(out.color).toMatch(/olive|sage|khaki|green/);
		expect(out.label).toBe(`${out.color} baseball cap`);
		expect(out.label.toLowerCase()).not.toContain('black');
	});

	it('keeps true black leather when crop is dark-neutral', () => {
		const out = reconcileClosetAppearance({
			label: 'black leather jacket',
			color: 'black',
			category: 'outerwear',
			subcategory: 'jacket',
			cropColor: { h: 0, s: 0.05, l: 0.15 },
		});
		expect(out.color).toBe('black');
		expect(out.label).toMatch(/black/i);
		expect(out.typeLabel).toMatch(/leather jacket/i);
	});

	it('hslToPrimaryColorWord buckets sage/olive', () => {
		expect(hslToPrimaryColorWord({ h: 95, s: 0.3, l: 0.5 })).toBe('sage');
		expect(hslToPrimaryColorWord({ h: 95, s: 0.3, l: 0.3 })).toBe('olive');
	});
});
