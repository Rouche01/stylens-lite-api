#!/usr/bin/env node
/**
 * Re-hygienize display label/color for EVAL_USER_ID closet tiles (no Vectorize rewrite).
 *
 * Requires: npm run dev, ADMIN_API_KEY + EVAL_USER_ID in .dev.vars
 * Apply also needs CLOSET_APPEARANCE_BACKFILL_ENABLED=true in .dev.vars
 *
 *   npm run backfill:closet-appearance
 *   npm run backfill:closet-appearance -- --apply
 *   node scripts/backfill-closet-appearance.mjs [--apply] [userId]
 */
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');

function parseDevVars(text) {
	const out = {};
	for (const line of text.split('\n')) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith('#')) continue;
		const eq = trimmed.indexOf('=');
		if (eq < 0) continue;
		const key = trimmed.slice(0, eq).trim();
		let value = trimmed.slice(eq + 1).trim();
		if (
			(value.startsWith('"') && value.endsWith('"')) ||
			(value.startsWith("'") && value.endsWith("'"))
		) {
			value = value.slice(1, -1);
		}
		out[key] = value;
	}
	return out;
}

function parseArgs(argv) {
	const flags = new Set();
	const positional = [];
	for (const arg of argv) {
		if (arg.startsWith('--')) flags.add(arg);
		else positional.push(arg);
	}
	return {
		apply: flags.has('--apply'),
		userId: positional[0] || null,
	};
}

async function main() {
	const { apply, userId: argvUser } = parseArgs(process.argv.slice(2));
	const env = parseDevVars(await readFile(join(ROOT, '.dev.vars'), 'utf8'));
	const base = (env.EVAL_API_BASE_URL || 'http://127.0.0.1:8787').replace(/\/$/, '');
	const adminKey = env.ADMIN_API_KEY;
	const userId = (argvUser || env.EVAL_USER_ID || '').trim();

	if (!adminKey || adminKey === 'dummy') {
		throw new Error('ADMIN_API_KEY missing/dummy in .dev.vars');
	}
	if (!userId) {
		throw new Error('EVAL_USER_ID missing — set in .dev.vars or pass as argv');
	}

	const dryRun = !apply;
	console.log(
		`Appearance backfill — ${dryRun ? 'dry-run' : 'APPLY'} → ${base}/closet/eval/appearance-backfill`
	);

	const res = await fetch(`${base}/closet/eval/appearance-backfill`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			'x-admin-api-key': adminKey,
		},
		body: JSON.stringify({ userId, dryRun }),
	});
	const text = await res.text();
	let body;
	try {
		body = JSON.parse(text);
	} catch {
		body = { raw: text };
	}
	if (!res.ok) {
		console.error(`Backfill failed (${res.status}):`, body);
		process.exit(1);
	}
	console.log(JSON.stringify(body, null, 2));
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
