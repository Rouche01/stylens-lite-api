import { describe, expect, it } from 'vitest';
import { packshotColorHint, packshotTypeLabel } from '../src/services/closet_face';
import { closetTypePhrase } from '../src/utils/closet_appearance';

describe('packshotTypeLabel', () => {
	it('prefers footwear subcategory over a boots-biased free-text label', () => {
		expect(
			packshotTypeLabel({
				label: 'black boots',
				category: 'footwear',
				subcategory: 'sneakers',
			})
		).toBe('sneakers');
	});

	it('uses boots subcategory when extract says boots', () => {
		expect(
			packshotTypeLabel({
				label: 'black leather boots',
				category: 'footwear',
				subcategory: 'boots',
			})
		).toBe('boots');
	});

	it('strips boot words when subcategory is missing (falls back to shoe if only a color left)', () => {
		expect(
			packshotTypeLabel({
				label: 'black chelsea boots',
				category: 'footwear',
				subcategory: null,
			})
		).toBe('shoe');
		expect(
			packshotTypeLabel({
				label: 'boots',
				category: 'footwear',
			})
		).toBe('shoe');
		// Type-only: color stripped via shared closetTypePhrase (same as D1 hygiene).
		expect(
			packshotTypeLabel({
				label: 'white leather sneakers',
				category: 'footwear',
				subcategory: null,
			})
		).toBe('leather sneakers');
	});

	it('delegates type hygiene to closetTypePhrase (no second stripper)', () => {
		expect(
			packshotTypeLabel({
				label: 'black baseball cap',
				category: 'accessory',
				subcategory: 'hat',
			})
		).toBe(
			closetTypePhrase({
				label: 'black baseball cap',
				category: 'accessory',
				subcategory: 'hat',
			})
		);
	});

	it('strips color from accessory labels so olive caps are not prompted as black', () => {
		expect(
			packshotTypeLabel({
				label: 'black baseball cap',
				category: 'accessory',
				subcategory: 'hat',
			})
		).toBe('baseball cap');
	});

	it('strips color from apparel type labels', () => {
		expect(
			packshotTypeLabel({
				label: 'black leather jacket',
				category: 'outerwear',
				subcategory: 'jacket',
			})
		).toBe('leather jacket');
	});
});

describe('packshotColorHint', () => {
	it('omits accessory color hints (reference pixels win)', () => {
		expect(packshotColorHint({ color: 'black', category: 'accessory' })).toBeNull();
	});

	it('keeps apparel color hints', () => {
		expect(packshotColorHint({ color: 'navy', category: 'outerwear' })).toBe('navy');
	});
});
