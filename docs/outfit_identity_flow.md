# Outfit identity analysis flow

How an uploaded outfit photo becomes closet tiles, pending matches, Vectorize vectors, and (optionally) display faces.

**Entry:** classification tags outfit images → `CLOSET_IDENTITY_QUEUE` (`kind: closet_identity`).  
**Core:** `OutfitIdentityService.process` / `resolveMatch` in `src/services/identity/outfitIdentity.svc.ts` (writer in `write/`).  
**Repair:** `closet_vector_repair` + hourly `closet_vector_backfill` scan.  
**Faces:** `CLOSET_GARMENT_FACE_QUEUE` (`closet-garment-face`) via `GarmentFaceService` — cutout + packshot, flag-gated.  
**No Durable Object** — one writer per user via queue + `identity_inflight`.

The Flutter app **never** calls `POST /outfits/extract`. Production identity is entirely **async** after style-analysis classification (`closet-browse` + outfit tags). Admin/eval may run the same `process()` in-request.

## Statuses

Closet indexing: `committed` → `indexing` → `indexed` | `index_degraded`  
Match lifecycle: `pending` → claimed (CAS reserved) → done (`same` / `new`)  
Face source (read preference): `flatlay` > `cutout` > `crop`

## Appearance / label hygiene (contract)

Extract `label` + `color` are a **proposal**, not the closet title. At create / ask→new the API runs one hygiene pipeline (`hygienizeClosetAppearance` / `reconcileClosetAppearance` in `src/utils/closet_appearance.ts`) and persists the result. Stages: junk/over-specific rename → type normalize (incl. footwear subcategory) → color reconcile → compose `label`. Packshot `packshotTypeLabel` / `packshotColorHint` are **thin wrappers** over that module — no second ad-hoc stripper.

### Canonical fields

| Concept | Stored? | Meaning |
|---------|---------|---------|
| `subcategory` | D1 `closet_items.subcategory` | Taxonomy slug (`hat`, `sneakers`, `jeans`, …). Unchanged by hygiene. |
| Type phrase (`typeLabel`) | Not a column (yet) | Hygiened “what it is” — color + light style bias stripped; prefer specific subcategory (or alias collapse) unless free-text clearly refines it (`leather jacket`, `baseball cap`). Built by `closetTypePhrase` / `packshotTypeLabel`. |
| `color` | D1 `closet_items.color` | Hygiened primary color word. Prefer crop HSL when extract conflicts (e.g. olive pixels vs “black”). |
| `label` | D1 `closet_items.label` | **Display string** for list/detail/rename. Usually `"{color} {typePhrase}"`. Prefer keeping this column as display (no separate `display_label` for now). |

`ClosetAppearance` also returns `reconciled: boolean` (logged as `closet_appearance_reconciled`) when color and/or label were corrected vs extract.

### Who consumes what

| Consumer | Fields | Rules |
|----------|--------|-------|
| **Flutter list / detail** | `label`, `color` (+ `category` / `subcategory`) | Show D1 `label` as the tile/title name. Optional color chip may use `color`. Do **not** re-parse raw extract or invent a second display name. |
| **Flutter ask sheet** | `GET /closet/matches/pending` → `candidate.*` + `probe.*` | **Same as …?** lead with **`candidate.label` / `candidate.color`** (closet D1 owner name). Use **`probe.label` / `probe.color`** only for this-crop / “new item” / side-by-side compare (hygiened provisional). Raw extract stays in `probe.extract_*` for debug. `appearance_outcome` is `keep` \| `rename` \| `ignore`. Not a closet tile until resolve. |
| **Packshot / preview** | `hygienizedPackshotHints` → type + color hint | Face queue + preview run the same hygiene before Nano Banana. Create / ask→new enqueue prefers **D1** summary (hygiened at write); ask→same uses **candidate** D1 (never overwrites owner label). Logs `closet_appearance_reconciled` when renamed. |
| **Identity / Vectorize** | Crop embeds + boxes | Hygiene is **display only** — does not change embeddings, match keys, or cosine. |

### Ask sheet copy (Flutter)

Pending payload already returns both sides — no new fields. Product copy:

| UI line | Source | Why |
|---------|--------|-----|
| “Same as **X**?” | `candidate.label` (+ optional `candidate.color`) | Stable closet tile name; later wears must not rename the owner via this crop’s nickname. |
| This-crop / “looks like a new …” / compare | `probe.label` / `probe.color` | Hygiened provisional for *this* photo only. |
| Debug / calibration | `probe.extract_label` / `probe.extract_color` | Raw extract; never primary UI. |

Lighting can still flip provisional probe words (e.g. warm sneakers); that must not change what “Same as” shows once the candidate exists.

### Match vs display (lighting)

Identity **match** and closet **display names** are different jobs. Do not treat a word flip on the tile as a false ask / miss.

| Concern | What it uses | What “good” means |
|---------|--------------|-------------------|
| **Match** | DINOv3 crop embed + soft `color_distance` | Same physical garment → ask/create/link correctly across lighting |
| **Display** | Hygiened `label` / `color` on D1 (and provisional `probe.*` for this crop) | Coarse, stable title the user can recognize — not an exact spectrophotometer reading |

**First create wins.** Silent create / ask→new writes hygiened `label`+`color` once. Later wears (`ask→same`) keep the owner name; they do **not** quietly rewrite D1 from a brighter/dimmer crop. User rename remains the escape hatch.

**Warm multi-tone footwear.** Phone photos of brown/orange/tan sneakers often land in the same mid-warm hue band (`h ≈ 20–45`) with different lightness. Without softening, dim vs bright first photos froze different words (`orange` vs `brown`) forever. Footwear hygiene collapses **saturated** warm crops to a **family** word (`brown` / light `tan`) — apparel still keeps vivid `orange`. **White sneakers under warm indoor cast** are different: mean crop HSL looks mid-warm but sat stays moderate — keep/prefer `white` (never rename white→brown). See `hslToPrimaryColorWord` / warm-cast-white + warm-family reconcile in `closet_appearance.ts`.

**Not in scope — white-balance / global color balance before match.** Gray-World, CLAHE, or WB “to get the exact color” before DINOv3 is **rejected** as the fix for display names: phone outfit lighting is not recoverable that way, and balancing the whole image tends to hurt match more than it helps labels. Soften display words + candidate-first ask copy instead; leave match knobs alone unless a labeled replay proves otherwise.

#### Smoke example — Christmas sneakers (lighting-label, not false ask)

Trigger (pre-fix): `smoke_2026-11-26T14-01-45-892Z` on fixtures `20251225_*` — identity ask OK; risk was **dim-first create locking the wrong warm word**.  
Verify (post warm-bucket, pre white-protect): `smoke_2026-11-26T18-32-26-237Z` — stable but **wrong** `brown sneakers` (shoes are white Pumas; warm cast).  
Verify (white-protect): `smoke_2026-11-26T18-58-23-587Z` — create/ask **`white sneakers`**; tee stays `gray`; replay check via `identity:replay`.

```bash
# Bust extract cache after appearance/prompt changes; confirm create titles stay in one warm family
npm run extract:smoke -- --reuse-extract --bust-extract-cache \
  20251225_102733.jpg 20251225_102758.jpg
npm run identity:replay -- --smoke tmp/extract_smoke/smoke_<id>.json
```

**Pass signals (display):** create titles for the pair share the same warm family (`brown`/`tan`, not orange↔brown flip). **Pass signals (identity):** ask still hits; replay ≥ 4/4. A lighting word difference on provisional probe copy alone is **not** a false ask.

Plan: [`.cursor/plans/display_color_lighting_stability_a1b2c3d4.plan.md`](../.cursor/plans/display_color_lighting_stability_a1b2c3d4.plan.md).

### Hard rules

1. **One hygiene entrypoint** — create, ask→new, and packshot type/color helpers share `closet_appearance` (packshot is a thin wrapper, not a parallel cleaner).
2. **Ignore stays ignore** — extract sanitize + `closetCreateIgnoreReason` drop junk (tiny boxes, low confidence, hem-peek labels via `isJunkPeekExtractLabel`). Hygiene `outcome: 'ignore'` matches that family and **never** rescues those rows into D1 by renaming. `outcome: 'rename'` is only for **kept** items (taxonomy / color cleanup).
3. **User rename** already edits `label` only; hygiene must not fight an explicit user rename on later wear links (`ask→same` uses candidate D1 appearance).
4. **Match knobs ≠ display words** — do not “fix” warm lighting titles by changing `COLOR_DISTANCE` / ask floor or by WB before embed; see Match vs display above.

### Junk gate vs hygiene

| Layer | What it does |
|-------|----------------|
| Extract sanitize | Drops junk peek labels / implausible boxes before identity. |
| `closetCreateIgnoreReason` | Defense in depth: junk peek label, unusable box, soft low-confidence → `ignored_*` (no tile, no ask). |
| `hygienizeClosetAppearance` | `ignore` for junk peek labels; `rename` when a kept item’s type/color/label is cleaned (e.g. bare scrap type → subcategory, olive-as-black color). |

### Extract prompt (type-first)

Outfit extraction (`src/llm/prompts/outfit_extraction.ts` + schema) asks for **type-only** `label` and color **only** in `color` (examples: baseball cap / leather jacket; olive-cap and light-jeans lighting traps called out). Hygiene still corrects leftovers.

After changing that prompt or schema, bust the smoke extract cache so Claude re-runs:

```bash
npm run extract:smoke -- --reuse-extract --bust-extract-cache
```

### Smoke check — olive / sage cap (label hygiene)

Canonical fixture for “extract said black, pixels are olive”:

```bash
# IMG_3009 cycle includes the olive/sage baseball cap (see docs/identity_manifest.md)
npm run extract:smoke -- --reuse-extract --bust-extract-cache \
  IMG_3009.jpg B016F629-2536-4E9D-A065-795EF80F88C4_1_102_o.jpeg IMG_0379.JPG
```

**Pass signals (display, not identity knobs):**

| Check | Expect |
|-------|--------|
| Cap D1 / smoke `label` + `color` | Not `black …` when crop HSL is chromatic green/olive/sage |
| Type | `baseball cap` / `hat` family — type-first, color only in `color` |
| Packshot hint | Type-only for accessories (`appearanceColorHint` omits accessory color) |
| Unit tables | `test/closet_appearance.spec.ts` (type / color / junk); `test/closet_appearance_backfill.spec.ts` |

Identity ask/create rates for this cycle are a separate bar (`docs/identity_ship_checklist.md`). Hygiene must not change embeddings.

### Write / packshot surfaces

| Surface | Hygiened D1? | Packshot job payload |
|---------|--------------|----------------------|
| Silent create | Yes (`commit`) | `enqueueGarmentFacesForCreatedItems` prefers D1 summary; consumer re-hygienizes |
| Ask → new | Yes (`resolveMatch`) | Prefers D1 summary after create |
| Ask → same | No (owner label kept) | Candidate D1 label/color only |
| Ask pending UI | No tile yet | **Same as** → `candidate.label`/`color` (D1); this-crop / new framing → hygiened `probe.label`/`color` (crop HSL via `json_extract`, not full probe vector) |
| Preview regenerate | Reads D1 | `hygienizedPackshotHints` on detail fields |

Plan: [`.cursor/plans/closet_label_hygiene_a1b2c3d4.plan.md`](../.cursor/plans/closet_label_hygiene_a1b2c3d4.plan.md).

### Eval appearance backfill (optional)

Legacy eval tiles created before hygiene can be re-labeled without re-embedding:

```bash
npm run backfill:closet-appearance              # dry-run (EVAL_USER_ID only)
# .dev.vars: CLOSET_APPEARANCE_BACKFILL_ENABLED=true
npm run backfill:closet-appearance -- --apply   # writes label + color only
```

`POST /closet/eval/appearance-backfill` — admin key; `userId` must match `EVAL_USER_ID`; default `dryRun: true`. Does **not** rewrite Vectorize.

## Happy path (queue)

```mermaid
flowchart TD
  A[Enqueue closet_identity job] --> B[Acquire identity_inflight]
  B -->|busy| R[Retry ~30s]
  B --> C[Prior-create searchable gate]
  C -->|budget exhaust| D[Mark index_degraded]
  C -->|stamped| E[Process crops sequentially]
  D --> E
  E --> F{ANN + unindexed D1 probes}
  F -->|ask band| G[Pending match + probe_embed]
  F -->|create| H[D1 tile first + probe]
  H --> I[Best-effort Vectorize upsert]
  I --> J[Enqueue backfill/repair]
  H --> L[Enqueue garment-face cutout + packshot]
  E --> K[Release identity_inflight]
  L --> M[closet-garment-face consumer]
  M --> N[Store cutout_image_key / flatlay_image_key]
```

Ask stays pending until the user resolves — **no** garment-face jobs while `pending`.

## Resolve HTTP

`POST .../resolve` stays off the writer lock and does not return `IdentityBusyError`.

- **same:** CAS + link wear + enqueue packshot (skip if `flatlay_image_key` already set; fresh claim only)  
- **new:** CAS + D1 create + enqueue index + enqueue packshot (fresh claim only)  
- Same decision again → 200; opposite → 409 (conflicting decision on the same match)

## Garment faces (display)

Identity / Vectorize **always** use real padded crops. Cutout and packshot are presentation only.

| Trigger | Cutout (`GARMENT_FACE_CUTOUT_ENABLED`) | Packshot (`GARMENT_FACE_PACKSHOT_ENABLED`) |
|---------|----------------------------------------|--------------------------------------------|
| Silent **create** (new tile on queue) | Enqueue after `process` | After cutout settles when both on (`followWithPackshot`); else enqueue alone |
| Ask → **new** | If packshot asked and no cutout yet → cutout first | Enqueue on fresh claim (or deferred behind cutout) |
| Ask → **same** | Same deferral when cutout missing | Enqueue on fresh claim (skip if flatlay exists) |
| Ask **pending** | No | No |
| Browse / list | No generation | No generation |

- Queue: `CLOSET_GARMENT_FACE_QUEUE` — jobs `type: cutout | packshot` (`src/services/closet_face/garmentFace.svc.ts`).  
- Cutout: gated SAM + BiRefNet (stricter thresholds for **footwear**); reject → keep crop face.  
- Packshot: **active provider** `fal-ai/nano-banana/edit` via `FAL_MODELS.packshot` / `falNanoBananaFlatlay` (hardened reference-lock prompts). Prefers stored cutout when present, else **padded crop** (never the full outfit photo).  
- **Hybrid routing** (`packshotRenderPolicy`):  

| Category | Policy | Notes |
|----------|--------|-------|
| Apparel / accessory | **generative** (Nano Banana) | No-invent + category prompt packs; accessories omit color hint |
| Footwear | **studio** letterbox | Trusted cutout when `passesFootwearStudioCutout`, else padded crop. `PACKSHOT_FOOTWEAR_GENERATIVE=true` opts into Nano Banana (off by default) |

- Packshot type label prefers subcategory (e.g. `sneakers` not free-text `boots`).  
- **Backdrop (≤2 swatches):** dark garments → soft mint `#E8F0EE`; light garments → soft charcoal `#6B736E` (`resolvePackshotStudioBackground`). Solid seamless only — no floor/wall seam or fabric texture. Used in Nano Banana prompts and footwear studio pad.  
- **Bake-off / cost:** rubric [`docs/packshot_bakeoff_rubric.md`](./packshot_bakeoff_rubric.md); baseline + jeans re-judge in `tmp/packshot_bakeoff/`. Hardening beat baseline invent failures → **no model swap**. Prod gate: packshot p95 ≲ 12s, ~$0.04/generative tile (+ cutout stack); footwear studio adds $0 Fal packshot; keep `GARMENT_FACE_PACKSHOT_ENABLED` local/eval until signed off; queue stays async (no sync wait on extract).  
- List/detail: `isolated_image_url` prefers flatlay > cutout > crop; expose `crop_image_url` + `face_source` + `packshot_ready`.  
- Judge (eval only): `GET /closet/eval/faces?userId=<EVAL_USER_ID>&admin_key=…` — crop | stored cutout | stored packshot gallery (`&format=json` for tooling). Eval UI **Faces** tab proxies via `/api/closet-faces`.  
- Quality plan: [`.cursor/plans/closet_garment_face_quality_b7e4c901.plan.md`](../.cursor/plans/closet_garment_face_quality_b7e4c901.plan.md).

### Browse-ready contract (Flutter)

**Create ≠ browse-ready.** D1/Vectorize tiles exist as soon as identity creates; packshot is async presentation.

| Surface | Contract |
|---------|----------|
| `GET /closet/items` | Each item includes `packshot_ready` (`true` iff `flatlay_image_key` set) and `face_source` (`flatlay` \| `cutout` \| `crop`). Response also has `packshot_only_browse` (mirrors `GARMENT_FACE_PACKSHOT_ENABLED`). |
| Packshot-only mode | When `packshot_only_browse: true`, list **omits** items without a packshot. Grid is uniform flatlay tiles — no crop/packshot mix. |
| Flag off (prod default today) | List returns all browse items; Flutter may hide until `packshot_ready` / `face_source === 'flatlay'` using the same PostHog / remote flag as the API. |
| `GET /closet/items/:id` | Same `packshot_ready` + face fields. In packshot-only mode, non-ready items return **404** (not in wardrobe). |
| Ask / identity | Always use `crop_image_url` / padded crops — never wait on packshot. |
| Preparing UX | See **Preparing tiles** below — client owns placeholders; API supplies ids + readiness. |

#### Preparing tiles

**Create ≠ browse-ready.** Identity can mint a `closet_item_id` before the packshot job finishes. Under packshot-only browse, list/detail **omit / 404** non-ready items, so the client cannot discover preparing tiles by polling the wardrobe alone.

| Source | What the client gets | How to drive preparing UX |
|--------|----------------------|---------------------------|
| Silent create (queue) | Catalog realtime `closet_item_ids` (no face-complete notify) | Treat newly broadcast ids as preparing until they appear on `GET /closet/items` with `packshot_ready: true` (or poll list with packshot-only off / same remote flag). |
| `POST .../matches/:id/resolve` (`same` or `new`) | Full resolve JSON including `closet_item_id` + **`packshot_ready`** | Fresh ask→new is almost always `packshot_ready: false` (enqueue is async). Show a skeleton keyed by `closet_item_id`; refresh list/detail until ready (or until flag-off list shows the crop face). |
| Failed resolve | `identity_status: 'failed'`; `packshot_ready` is `null` (no id) or `false` (id claimed but not finished) | Do not show a preparing tile for failed commits. |

Enqueue already runs on create and ask→new / ask→same (flag-gated). No extra broadcast field is required if the app keeps the resolve/catalog ids locally and polls list for `packshot_ready`. Do **not** block extract or resolve on packshot.

#### Detail: hero vs worn-in

Detail uses the **same face preference as list** — no separate packshot field.

| Client surface | API fields | Notes |
|----------------|------------|--------|
| **Hero / catalog face** | `isolated_image_url` + `face_source` + `packshot_ready` | Prefer stored face: `flatlay` > `cutout` > padded crop isolate. When `face_source === 'flatlay'`, hero should show the packshot (same asset as the grid tile). |
| **Worn-in / shoppable context** | `original_image_url` + `bounding_box` | Full outfit photo with the item box — secondary UI (how it was worn), not the wardrobe twin. |
| **Debug / identity crop** | `crop_image_url` | Always the padded photo crop isolate of the latest wear (even when hero is flatlay). |
| **Wear history rows** | `wear_history[].original_image_url` + `wear_history[].isolated_image_url` + box | Each row stays **crop isolates** of that wear — not packshot. Do not swap history thumbs to flatlay. |

Do **not** bind the detail hero to `original_image_url` + box when a face is ready — that is the old shoppable layout. Hero = `isolated_image_url` (packshot when ready).

#### Masonry / tile aspect

The API **does not lay out** the closet grid (no column engine). It only returns sizing hints.

| Field / fact | Meaning |
|--------------|---------|
| `tile_aspect_ratio` | From **wear bbox** × photo size (`closetTileAspectRatio`) — correct for **padded crop** tiles. |
| Packshot / flatlay assets | Forced **1:1** (Nano Banana `aspect_ratio: '1:1'`; footwear studio letterbox to square). |
| `face_source === 'flatlay'` (or packshot-only browse) | Client tile **frames should use aspect `1.0`**. Do **not** feed crop `tile_aspect_ratio` into packshot frames — that stretches or letterboxes wrong. |
| Crop / cutout faces | Client may use `tile_aspect_ratio` as today. |

**Prefer client branch on `face_source` (and packshot-only mode)** over the API rewriting `tile_aspect_ratio` to `1` on flatlay rows — keeps crop-mode layouts truthful if the flag is off.

No Flutter implementation lives in this repo — API fields + this doc are the contract.

## Sync vs queue boundaries

| Work | Where | Notes |
|------|--------|--------|
| Presigned upload | Sync HTTP | No identity |
| Classify + enqueue | `waitUntil` after session/message | Outfit tags + PostHog `closet-browse` |
| Claude extract + Florence boxes | Inside `process()` on **queue consumer** | Same code as admin sync extract |
| `identity_inflight` lock | Inside `process()` | Busy → queue retry ~30s (5 attempts) |
| Searchable gate | Inside `process()` | Then `index_degraded` + local probes |
| Embed → Vectorize → policy | Sync in identity job | Ask = pending match; create = D1 tile |
| Cutout / packshot | Separate `closet-garment-face` queue | After create / resolve; flag-gated; never pending ask |
| Progress / catalog realtime | Identity queue path | HTTP extract does **not** broadcast catalog |
| Resolve same/new | Sync HTTP, **no** writer lock | May enqueue packshot |
| Admin `POST /outfits/extract` | Full `process()` **in-request** | Eval/smoke; 409 on busy; enqueues cutout+packshot for creates (same helper as queue) |

## Writer busy (409 vs queue retry)

| Path | Busy behavior |
|------|----------------|
| `CLOSET_IDENTITY_QUEUE` | `IdentityBusyError` → retry ~30s; give up after 5 attempts |
| `POST /outfits/extract` (admin/eval) | **409** with busy message — client must retry; not used by app capture |
| `POST .../resolve` | Never busy — stays off `identity_inflight` |
| `CLOSET_GARMENT_FACE_QUEUE` | Own consumer retries; does not hold `identity_inflight` |

## Degraded window

If Vectorize lags past the searchable-gate budget, tiles become `index_degraded` and the next outfit still runs. Local scoring against recent unindexed/degraded probes (`listRecentUnindexedProbes`) **and** pending-ask probes (`listRecentPendingMatchProbes`) prefers **ask** over silent duplicate creates — including when the ANN query itself throws. Pending asks store `probe_embed` but no closet tile; later outfits still score those crops (neighbor id = the pending match’s candidate tile) so mid-cycle rewear is not starved.

CF Images orient/crop/resize retries once on transient failures (5xx, 429, error **1031**, network timeouts). Per-item embed failure still fails that item only; the rest of the outfit continues.
