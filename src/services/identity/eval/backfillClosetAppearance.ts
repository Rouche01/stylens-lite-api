import type { ClosetDB } from 'db/closet';
import type { ClosetMatchProbeColor } from 'db/closet/types';
import {
	hygienizeClosetAppearance,
	type ClosetAppearanceOutcome,
} from 'utils/closet_appearance';
import { isEnvFlagEnabled } from 'utils/env_flag.utils';
import type { Logger } from 'utils/logger.utils';
import { assertEvalUserAllowed, EvalUserResetError, type ResetEvalUserEnv } from './resetEvalUser';

export type AppearanceBackfillEnv = ResetEvalUserEnv & {
	CLOSET_APPEARANCE_BACKFILL_ENABLED?: string;
};

export type AppearanceBackfillRow = {
	id: string;
	label: string;
	color: string;
	category: string;
	subcategory: string;
	cropColor: ClosetMatchProbeColor | null;
};

export type AppearanceBackfillDecision = {
	id: string;
	action: 'update' | 'skip_unchanged' | 'skip_ignore';
	outcome: ClosetAppearanceOutcome;
	from: { label: string; color: string };
	to: { label: string; color: string };
};

export type AppearanceBackfillResult = {
	user_id: string;
	dry_run: boolean;
	scanned: number;
	updated: number;
	skipped_unchanged: number;
	skipped_ignore: number;
	changes: AppearanceBackfillDecision[];
};

/** Pure: plan label/color updates from stored rows + crop HSL. No Vectorize. */
export function planClosetAppearanceBackfill(rows: AppearanceBackfillRow[]): AppearanceBackfillDecision[] {
	const out: AppearanceBackfillDecision[] = [];
	for (const row of rows) {
		const appearance = hygienizeClosetAppearance({
			label: row.label,
			color: row.color,
			category: row.category,
			subcategory: row.subcategory,
			cropColor: row.cropColor,
		});

		const from = { label: row.label, color: row.color };
		const to = { label: appearance.label, color: appearance.color };

		if (appearance.outcome === 'ignore') {
			out.push({ id: row.id, action: 'skip_ignore', outcome: appearance.outcome, from, to });
			continue;
		}

		const same =
			from.label.trim().toLowerCase() === to.label.trim().toLowerCase() &&
			from.color.trim().toLowerCase() === to.color.trim().toLowerCase();
		if (same) {
			out.push({ id: row.id, action: 'skip_unchanged', outcome: appearance.outcome, from, to });
			continue;
		}

		out.push({ id: row.id, action: 'update', outcome: appearance.outcome, from, to });
	}
	return out;
}

/**
 * Re-run display hygiene on an eval user's closet_items.
 * Dry-run by default. Writes require CLOSET_APPEARANCE_BACKFILL_ENABLED.
 */
export async function backfillClosetAppearance(params: {
	env: AppearanceBackfillEnv;
	closet: ClosetDB;
	userId: string;
	dryRun?: boolean;
	log?: Logger;
}): Promise<AppearanceBackfillResult> {
	const userId = assertEvalUserAllowed(params.env, params.userId);
	const dryRun = params.dryRun !== false;
	const log = params.log?.child({ service: 'closet_appearance_backfill', user_id: userId });

	if (!dryRun && !isEnvFlagEnabled(params.env.CLOSET_APPEARANCE_BACKFILL_ENABLED)) {
		throw new EvalUserResetError(
			'Refusing apply: set CLOSET_APPEARANCE_BACKFILL_ENABLED=true (dry-run is always allowed for EVAL_USER_ID)',
			403
		);
	}

	const items = await params.closet.listClosetItemsForAppearanceBackfill(userId);
	const rows: AppearanceBackfillRow[] = items.map((item) => ({
		id: item.id,
		label: item.label,
		color: item.color,
		category: item.category,
		subcategory: item.subcategory,
		cropColor: item.probe_embed?.crop_color ?? null,
	}));

	const decisions = planClosetAppearanceBackfill(rows);
	let updated = 0;
	let skippedUnchanged = 0;
	let skippedIgnore = 0;

	for (const decision of decisions) {
		if (decision.action === 'skip_unchanged') {
			skippedUnchanged += 1;
			continue;
		}
		if (decision.action === 'skip_ignore') {
			skippedIgnore += 1;
			continue;
		}

		if (!dryRun) {
			const wrote = await params.closet.updateClosetItemAppearance(userId, decision.id, decision.to);
			if (!wrote) {
				log?.warn('closet_appearance_backfill_update_missed', { closet_item_id: decision.id });
				continue;
			}
		}
		updated += 1;
		log?.info('closet_appearance_backfill_item', {
			closet_item_id: decision.id,
			dry_run: dryRun,
			from_label: decision.from.label,
			to_label: decision.to.label,
			from_color: decision.from.color,
			to_color: decision.to.color,
			outcome: decision.outcome,
		});
	}

	log?.info('closet_appearance_backfill_done', {
		dry_run: dryRun,
		scanned: rows.length,
		updated,
		skipped_unchanged: skippedUnchanged,
		skipped_ignore: skippedIgnore,
	});

	return {
		user_id: userId,
		dry_run: dryRun,
		scanned: rows.length,
		updated,
		skipped_unchanged: skippedUnchanged,
		skipped_ignore: skippedIgnore,
		changes: decisions.filter((d) => d.action === 'update'),
	};
}
