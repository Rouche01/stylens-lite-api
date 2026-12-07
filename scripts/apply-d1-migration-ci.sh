#!/usr/bin/env bash
# Apply one D1 migration file remotely for CI.
# Treats "duplicate column name" as already-applied (schema drift vs _migrations),
# then retries each ALTER TABLE ... ADD COLUMN so any missing columns still land.
# Usage: scripts/apply-d1-migration-ci.sh <migration.sql> [--env staging]
set -euo pipefail

FILE="${1:?migration file required}"
shift || true
EXTRA_ARGS=("$@")
NAME="$(basename "$FILE")"

wrangler_d1() {
	npx --no-install wrangler d1 execute GOSTYLENS_DB --remote "${EXTRA_ARGS[@]}" "$@"
}

set +e
OUT="$(wrangler_d1 --file="$FILE" 2>&1)"
STATUS=$?
set -e
echo "$OUT"

if [ "$STATUS" -eq 0 ]; then
	exit 0
fi

if ! echo "$OUT" | grep -qi 'duplicate column name'; then
	echo "❌ Migration failed: $NAME"
	exit "$STATUS"
fi

echo "⚠️ Duplicate column while applying $NAME — retrying ADD COLUMN statements individually."

while IFS= read -r stmt; do
	stmt="${stmt%;}"
	stmt="$(echo "$stmt" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
	[ -z "$stmt" ] && continue
	echo "  → $stmt"
	set +e
	STMT_OUT="$(wrangler_d1 --command="$stmt" 2>&1)"
	STMT_STATUS=$?
	set -e
	echo "$STMT_OUT"
	if [ "$STMT_STATUS" -ne 0 ] && ! echo "$STMT_OUT" | grep -qi 'duplicate column name'; then
		echo "❌ Statement failed in $NAME"
		exit "$STMT_STATUS"
	fi
done < <(grep -E -i '^\s*ALTER\s+TABLE\s+.+\s+ADD\s+COLUMN\s+' "$FILE")

echo "✅ $NAME schema is up to date (duplicate columns ignored)."
