# Packshot bake-off rubric

Fixed scorecard for comparing packshot paths (Nano Banana baseline → hardening → alt models).  
Plan: [`.cursor/plans/packshot_generation_optimize_a1b2c3d4.plan.md`](../.cursor/plans/packshot_generation_optimize_a1b2c3d4.plan.md).

**Rules:** same source image, same hygiened type label (+ color hint policy), same BG intent (mint/charcoal). Blind the model name when scoring. Footwear expects **studio card**, not a generative win.

## Fixture set (`outfits-set-v1`)

| Tile id | Photos (cycle) | Piece | Why in set |
|---------|----------------|-------|------------|
| `cap-logo` | IMG_3009 cycle (`IMG_3009` / `B016F629-…` / `IMG_0379`) | Olive/sage baseball cap | Logo/print + color drift (classic olive→black) |
| `jeans-light` | IMG_3009 or Apr3 | Light / mid denim | Material + silhouette under generative flatlay |
| `outerwear-dark` | Apr3 (`20260403_*`) or IMG_3009 jacket | Dark leather / jacket | Dark garment + mint BG; silhouette |
| `knit-light` | IMG_3009 (`IMG_0379` cream sweater) or beige pants wear | Light / beige knit or light bottom | Light garment + charcoal BG; washout |
| `footwear-studio` | Christmas `20251225_*` or IMG_3009 sneakers | White / samba sneakers | **Control:** studio pad path; generative not the target |

Extend only if a category is missing after one full Faces pass — do not grow the set mid-bake-off.

## Scoring (0–2 per axis)

| Axis | 0 | 1 | 2 |
|------|---|---|---|
| **Color** | Wrong family (olive→black, white→brown) | Close but off shade | Matches crop / known garment |
| **Logo / print** | Invented or erased logo/text | Partial / soft | Faithful to reference |
| **Silhouette** | Wrong type or melted shape | Usable but distorted | Clean product-like outline |
| **BG policy** | Busy / hex text / wrong family | Plain but wrong mint↔charcoal | Soft mint or charcoal per policy |
| **No invent** | Extra straps, wrong shoe, fantasy details | Minor invent | Reference-locked |

**Tile score** = sum of five axes (0–10). **Path score** = mean tile score (footwear excluded from generative mean; report separately as studio pass/fail).

## Scorecard template

Copy per candidate run (fill after Faces eval / smoke):

```text
Bake-off run
  date:
  smoke_id / faces pass:
  provider / model:
  prompt / flag notes:
  hygiened labels: yes/no

Tile            Color Logo Silh BG  Invent  Total  duration_ms  notes
cap-logo
jeans-light
outerwear-dark
knit-light
footwear-studio   —    —    —   —   —      studio ok?   —

Generative mean (excl footwear):
p50 / p95 duration_ms (packshot):
approx $/ready-tile:
Win / lose vs Nano Banana baseline:
```

Store filled cards under `tmp/packshot_bakeoff/` (gitignored) or paste a summary table back into the optimize plan when a winner is chosen.

## How to gather artifacts

```bash
# Hygiened labels on; local packshot flag on
npm run extract:smoke -- --reuse-extract   # fixture subset as needed
# Eval UI Faces tab, or:
# GET /closet/eval/faces?userId=<EVAL_USER_ID>&admin_key=…&format=json
```

Log fields: `fal_request_ok` / `failed` with `use_case=packshot`, `duration_ms`; face logs `packshot_type_label`, `packshot_color_hint`, `packshot_background`.

## Pass bar

- Hardening or alt model **beats or ties** baseline mean on generative tiles, with **no** footwear regression (studio still correct).  
- Cap **color** and **logo** each ≥ 1 before calling a path “shippable.”  

### Verdict (2026-11-26)

Hardening cleared the bar → **skip model bake-off** for now.

| Path | Decision |
|------|----------|
| Apparel / accessory | Keep **`fal-ai/nano-banana/edit`** + hardened prompts |
| Footwear | **Studio only** (`PACKSHOT_FOOTWEAR_GENERATIVE` off) |
| Jeans invent | Re-judge ~5 → ~8–9 (wing logos gone) |

### Prod cost / latency gate

| Gate | Budget |
|------|--------|
| Packshot Fal `duration_ms` p95 | ≲ **12s** (baseline sample ~10.2s) |
| $/generative ready tile | ~**$0.04** list (`nano-banana/edit`); footwear studio **$0** Fal packshot |
| Cutout/matte | Extra Fal spend (SAM + BiRefNet) — track separately |
| Enable flag | `GARMENT_FACE_PACKSHOT_ENABLED` local/eval until gate signed; queue async — never block extract |
| Rate limits | Defer global Fal concurrency until 429s appear |

Re-open model bake-off only if invent/color still fails ship bar on a fresh Faces pass.
