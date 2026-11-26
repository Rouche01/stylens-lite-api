import { describe, expect, it } from 'vitest';
import { planClosetAppearanceBackfill } from '../src/services/identity/eval/backfillClosetAppearance';

describe('planClosetAppearanceBackfill', () => {
	it('plans olive-as-black rename when crop is chromatic', () => {
		const decisions = planClosetAppearanceBackfill([
			{
				id: 'cap-1',
				label: 'black baseball cap',
				color: 'black',
				category: 'accessory',
				subcategory: 'hat',
				cropColor: { h: 95, s: 0.35, l: 0.42 },
			},
		]);
		expect(decisions).toHaveLength(1);
		expect(decisions[0]).toMatchObject({
			id: 'cap-1',
			action: 'update',
			outcome: 'rename',
		});
		expect(decisions[0].to.color).not.toBe('black');
		expect(decisions[0].to.label.toLowerCase()).not.toContain('black');
	});

	it('skips unchanged hygiened rows', () => {
		const decisions = planClosetAppearanceBackfill([
			{
				id: 'jeans-1',
				label: 'black jeans',
				color: 'black',
				category: 'bottom',
				subcategory: 'jeans',
				cropColor: { h: 20, s: 0.05, l: 0.12 },
			},
		]);
		expect(decisions[0]?.action).toBe('skip_unchanged');
	});

	it('skips junk ignore without proposing a D1 wipe', () => {
		const decisions = planClosetAppearanceBackfill([
			{
				id: 'junk-1',
				label: 'gray band',
				color: 'gray',
				category: 'top',
				subcategory: 'sweatshirt',
				cropColor: null,
			},
		]);
		expect(decisions[0]?.action).toBe('skip_ignore');
	});
});
