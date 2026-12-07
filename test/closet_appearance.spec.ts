import { describe, expect, it } from 'vitest';
import {
	appearanceColorHint,
	closetTypePhrase,
	extractColorConflictsWithCrop,
	hslToPrimaryColorWord,
	hygienizeClosetAppearance,
	reconcileClosetAppearance,
	stripColorWordsFromLabel,
} from '../src/utils/closet_appearance';

describe('closet appearance', () => {
	it('strips color words from extract labels', () => {
		expect(stripColorWordsFromLabel('black baseball cap')).toBe('baseball cap');
		expect(stripColorWordsFromLabel('light blue jeans')).toBe('jeans');
	});

	describe('closetTypePhrase (type normalize)', () => {
		it.each([
			// footwear
			{
				name: 'prefers sneakers subcategory over boots-biased label',
				input: { label: 'black boots', category: 'footwear', subcategory: 'sneakers' },
				want: 'sneakers',
			},
			{
				name: 'uses boots subcategory when taxonomy says boots',
				input: { label: 'black leather boots', category: 'footwear', subcategory: 'boots' },
				want: 'boots',
			},
			{
				name: 'falls back to shoe when free-text is only footwear style bias',
				input: { label: 'black chelsea boots', category: 'footwear', subcategory: null },
				want: 'shoe',
			},
			{
				name: 'keeps leather sneakers when no footwear subcategory',
				input: { label: 'white leather sneakers', category: 'footwear', subcategory: null },
				want: 'leather sneakers',
			},
			// accessories
			{
				name: 'maps hat + baseball cap phrase to baseball cap',
				input: { label: 'black baseball cap', category: 'accessory', subcategory: 'hat' },
				want: 'baseball cap',
			},
			{
				name: 'collapses bare cap alias to hat',
				input: { label: 'cap', category: 'accessory', subcategory: 'hat' },
				want: 'hat',
			},
			{
				name: 'collapses purse alias to bag',
				input: { label: 'black purse', category: 'accessory', subcategory: 'bag' },
				want: 'bag',
			},
			{
				name: 'keeps leather tote bag refinement',
				input: { label: 'leather tote bag', category: 'accessory', subcategory: 'bag' },
				want: 'leather tote bag',
			},
			// bottoms / tops / outerwear
			{
				name: 'prefers jeans over pants alias',
				input: { label: 'black pants', category: 'bottom', subcategory: 'jeans' },
				want: 'jeans',
			},
			{
				name: 'strips skinny style bias to jeans',
				input: { label: 'skinny jeans', category: 'bottom', subcategory: 'jeans' },
				want: 'jeans',
			},
			{
				name: 'collapses graphic tee to t-shirt',
				input: { label: 'graphic tee', category: 'top', subcategory: 't-shirt' },
				want: 't-shirt',
			},
			{
				name: 'keeps leather jacket refinement',
				input: { label: 'black leather jacket', category: 'outerwear', subcategory: 'jacket' },
				want: 'leather jacket',
			},
			{
				name: 'prefers hoodie when free-text conflicts',
				input: { label: 'sweater', category: 'top', subcategory: 'hoodie' },
				want: 'hoodie',
			},
			{
				name: 'renames junk band phrase to jeans',
				input: { label: 'band', category: 'bottom', subcategory: 'jeans' },
				want: 'jeans',
			},
			{
				name: 'keeps tank-top taxonomy slug',
				input: { label: 'tank', category: 'top', subcategory: 'tank-top' },
				want: 'tank-top',
			},
		])('$name', ({ input, want }) => {
			expect(closetTypePhrase(input)).toBe(want);
		});
	});

	describe('color reconcile (extract vs crop)', () => {
		it.each([
			{
				name: 'black extract vs olive crop conflicts',
				extract: 'black',
				crop: { h: 85, s: 0.35, l: 0.42 },
				conflicts: true,
			},
			{
				name: 'black extract vs near-black crop agrees',
				extract: 'black',
				crop: { h: 0, s: 0.05, l: 0.12 },
				conflicts: false,
			},
			{
				name: 'white extract vs dark crop conflicts',
				extract: 'white',
				crop: { h: 30, s: 0.2, l: 0.35 },
				conflicts: true,
			},
			{
				name: 'white extract vs bright crop agrees',
				extract: 'white',
				crop: { h: 40, s: 0.05, l: 0.9 },
				conflicts: false,
			},
			{
				name: 'navy extract vs olive crop does not use dark/white gate',
				extract: 'navy',
				crop: { h: 95, s: 0.3, l: 0.4 },
				conflicts: false,
			},
			{
				name: 'footwear orange extract vs mid-warm crop softens to brown',
				extract: 'orange',
				crop: { h: 30, s: 0.45, l: 0.51 },
				category: 'footwear',
				conflicts: true,
			},
			{
				name: 'footwear brown extract vs same mid-warm crop agrees',
				extract: 'brown',
				crop: { h: 30, s: 0.45, l: 0.51 },
				category: 'footwear',
				conflicts: false,
			},
			{
				name: 'apparel orange extract keeps vivid orange (no warm soften)',
				extract: 'orange',
				crop: { h: 30, s: 0.45, l: 0.51 },
				category: 'top',
				conflicts: false,
			},
			{
				name: 'footwear white extract + Christmas warm-cast crop keeps white (no conflict)',
				extract: 'white',
				crop: { h: 27.66, s: 0.191, l: 0.514 },
				category: 'footwear',
				conflicts: false,
			},
			{
				name: 'footwear white extract vs dark non-warm crop still conflicts',
				extract: 'white',
				crop: { h: 220, s: 0.25, l: 0.25 },
				category: 'footwear',
				conflicts: true,
			},
		])('$name', ({ extract, crop, category, conflicts }) => {
			expect(extractColorConflictsWithCrop(extract, crop, category ? { category } : undefined)).toBe(conflicts);
		});
	});

	it('hygienize and reconcile are the same entrypoint', () => {
		expect(hygienizeClosetAppearance).toBe(reconcileClosetAppearance);
	});

	describe('hygienize color + type compose', () => {
		it.each([
			{
				name: 'olive cap labeled black → chromatic rename (not black)',
				input: {
					label: 'black baseball cap',
					color: 'black',
					category: 'accessory',
					subcategory: 'hat',
					cropColor: { h: 90, s: 0.32, l: 0.45 },
				},
				want: {
					reconciled: true,
					outcome: 'rename' as const,
					typeLabel: 'baseball cap',
				},
				colorRe: /olive|sage|khaki|green/,
				labelMustNotInclude: 'black',
			},
			{
				name: 'true black leather when crop is dark-neutral',
				input: {
					label: 'black leather jacket',
					color: 'black',
					category: 'outerwear',
					subcategory: 'jacket',
					cropColor: { h: 0, s: 0.05, l: 0.15 },
				},
				want: {
					color: 'black',
					typeLabel: 'leather jacket',
				},
				colorRe: /black/i,
				labelMustNotInclude: null,
			},
			{
				name: 'light jeans keep blue when crop is mid blue denim',
				input: {
					label: 'blue jeans',
					color: 'blue',
					category: 'bottom',
					subcategory: 'jeans',
					cropColor: { h: 220, s: 0.25, l: 0.55 },
				},
				want: {
					color: 'blue',
					typeLabel: 'jeans',
					label: 'blue jeans',
					outcome: 'keep' as const,
				},
				colorRe: null,
				labelMustNotInclude: null,
			},
			{
				name: 'footwear orange extract + saturated warm crop → stable brown family',
				input: {
					label: 'orange sneakers',
					color: 'orange',
					category: 'footwear',
					subcategory: 'sneakers',
					cropColor: { h: 32, s: 0.5, l: 0.35 },
				},
				want: {
					color: 'brown',
					typeLabel: 'sneakers',
					label: 'brown sneakers',
					outcome: 'rename' as const,
					reconciled: true,
				},
				colorRe: null,
				labelMustNotInclude: 'orange',
			},
			{
				name: 'footwear orange extract + brighter saturated warm crop → same brown family',
				input: {
					label: 'orange sneakers',
					color: 'orange',
					category: 'footwear',
					subcategory: 'sneakers',
					cropColor: { h: 32, s: 0.5, l: 0.51 },
				},
				want: {
					color: 'brown',
					typeLabel: 'sneakers',
					label: 'brown sneakers',
					outcome: 'rename' as const,
					reconciled: true,
				},
				colorRe: null,
				labelMustNotInclude: 'orange',
			},
			{
				name: 'Christmas white sneakers: white extract + warm-cast crop stays white',
				input: {
					label: 'white sneakers',
					color: 'white',
					category: 'footwear',
					subcategory: 'sneakers',
					cropColor: { h: 27.66, s: 0.191, l: 0.514 },
				},
				want: {
					color: 'white',
					typeLabel: 'sneakers',
					label: 'white sneakers',
					outcome: 'keep' as const,
				},
				colorRe: null,
				labelMustNotInclude: 'brown',
			},
			{
				name: 'Christmas white sneakers: orange extract + warm-cast crop → white (not brown)',
				input: {
					label: 'orange sneakers',
					color: 'orange',
					category: 'footwear',
					subcategory: 'sneakers',
					cropColor: { h: 27.66, s: 0.191, l: 0.514 },
				},
				want: {
					color: 'white',
					typeLabel: 'sneakers',
					label: 'white sneakers',
					outcome: 'rename' as const,
					reconciled: true,
				},
				colorRe: null,
				labelMustNotInclude: 'brown',
			},
			{
				name: 'gray t-shirt + warm-cast tee crop stays gray',
				input: {
					label: 'gray t-shirt',
					color: 'gray',
					category: 'top',
					subcategory: 't-shirt',
					cropColor: { h: 20.56, s: 0.148, l: 0.468 },
				},
				want: {
					color: 'gray',
					typeLabel: 't-shirt',
					label: 'gray t-shirt',
					outcome: 'keep' as const,
				},
				colorRe: null,
				labelMustNotInclude: null,
			},
			{
				name: 'apparel orange hoodie keeps orange on warm mid crop',
				input: {
					label: 'orange hoodie',
					color: 'orange',
					category: 'top',
					subcategory: 'hoodie',
					cropColor: { h: 32, s: 0.5, l: 0.51 },
				},
				want: {
					color: 'orange',
					typeLabel: 'hoodie',
					label: 'orange hoodie',
					outcome: 'keep' as const,
				},
				colorRe: null,
				labelMustNotInclude: null,
			},
		])('$name', ({ input, want, colorRe, labelMustNotInclude }) => {
			const out = hygienizeClosetAppearance(input);
			expect(out).toMatchObject(want);
			if (colorRe) expect(out.color).toMatch(colorRe);
			if (labelMustNotInclude) {
				expect(out.label.toLowerCase()).not.toContain(labelMustNotInclude);
			}
		});
	});

	it('hslToPrimaryColorWord buckets sage/olive', () => {
		expect(hslToPrimaryColorWord({ h: 95, s: 0.3, l: 0.5 })).toBe('sage');
		expect(hslToPrimaryColorWord({ h: 95, s: 0.3, l: 0.3 })).toBe('olive');
	});

	it('footwear warm mid band: L≈0.35 and L≈0.51 map to the same family word', () => {
		const hue = 32;
		const sat = 0.5;
		const dim = hslToPrimaryColorWord({ h: hue, s: sat, l: 0.35 }, { category: 'footwear' });
		const mid = hslToPrimaryColorWord({ h: hue, s: sat, l: 0.51 }, { category: 'footwear' });
		expect(dim).toBe(mid);
		expect(dim).toBe('brown');
		// Apparel still splits orange in the mid-L band.
		expect(hslToPrimaryColorWord({ h: hue, s: sat, l: 0.51 }, { category: 'top' })).toBe('orange');
		expect(hslToPrimaryColorWord({ h: hue, s: sat, l: 0.35 }, { category: 'top' })).toBe('brown');
	});

	it('appearanceColorHint omits accessories', () => {
		expect(appearanceColorHint({ color: 'black', category: 'accessory' })).toBeNull();
		expect(appearanceColorHint({ color: 'navy', category: 'outerwear' })).toBe('navy');
	});

	describe('hygienize outcomes (junk gate)', () => {
		it.each([
			{
				name: 'ignores gray band peek — does not rescue into a tile name',
				input: {
					label: 'gray band',
					color: 'gray',
					category: 'top',
					subcategory: 'sweatshirt',
				},
				want: { outcome: 'ignore' as const, typeLabel: 'sweatshirt' },
			},
			{
				name: 'ignores fabric strip peek',
				input: {
					label: 'fabric strip',
					color: 'navy',
					category: 'bottom',
					subcategory: 'jeans',
				},
				want: { outcome: 'ignore' as const, typeLabel: 'jeans' },
			},
			{
				name: 'renames kept skinny jeans to jeans taxonomy',
				input: {
					label: 'skinny jeans',
					color: 'blue',
					category: 'bottom',
					subcategory: 'jeans',
				},
				want: { outcome: 'rename' as const, typeLabel: 'jeans', label: 'blue jeans' },
			},
			{
				name: 'keeps matching extract display',
				input: {
					label: 'navy hoodie',
					color: 'navy',
					category: 'top',
					subcategory: 'hoodie',
				},
				want: { outcome: 'keep' as const, typeLabel: 'hoodie', label: 'navy hoodie' },
			},
		])('$name', ({ input, want }) => {
			expect(hygienizeClosetAppearance(input)).toMatchObject(want);
		});
	});
});
