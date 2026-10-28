# Landing Page & Auth Consistency Harmonization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate marketing vanity fluff ("AI slop") and pure Emerald action chrome overload across the Landing Page and Authentication portal, harmonizing them with Modern Zinc Studio and Rezekify Teal design tokens.

**Architecture:**
1. **Factual Value Propositions (`FeatureSection.tsx`, `BenefitSection.tsx`)**: Purge synthetic percentage claims (`99.8%`, `85%`, `+38%`, `94%`, `Terverifikasi AI`). Replace them with deterministic Rezekify engine features (Automatic OCR Receipt Parsing, Operational Free Cash vs Locked Vault Isolation, Daily Safe Runway Math, and H-7 Upcoming Bills Early Warnings).
2. **Pure Emerald Semantic Isolation (`Navbar.tsx`, `HeroSection.tsx`, `CtaSection.tsx`, `FooterSection.tsx`, `AuthPage.tsx`)**: Decouple action buttons, active tab indicators, and chat bubbles from Emerald neon (`#10b981`), standardizing primary CTAs to Rezekify Teal (`#0d9488` / `teal-600` / `brand-600`) and mockup bubbles to Modern Zinc (`bg-zinc-800 text-zinc-100`).
3. **Responsive Mobile Spacing (`Navbar.tsx`)**: Calibrate mobile navbar layout on screens $\le 390\text{px}$ so the logo, theme switch, and auth buttons maintain clean breathing room with zero layout overflow.

**Tech Stack:** React 18, Vite, TypeScript, Tailwind CSS, Lucide React, Framer Motion, Playwright MCP.

**Spec:** `docs/superpowers/specs/2026-10-09-ui-ux-design-system-harmonization.md`, `DESIGN.md`.

## Global Constraints

- Strictly ZERO unicode raw emojis — enforce Lucide icons only.
- Strict Emerald Isolation: `#10b981` (and `emerald-500`) is reserved exclusively for positive financial telemetry (Runway Safe, Income credits, healthy state). Action chrome, brand buttons, and primary CTAs must use Rezekify Teal (`#0d9488` / `teal-600`).
- Modern Zinc Canvas: Dark surfaces must adhere to Obsidian (`#0c0c0e`), card surfaces (`#141417`), and subtle borders (`border-zinc-800/80` or `border-white/[0.08]`).
- Zero Horizontal Overflow: `scrollWidth <= innerWidth` across all viewport sizes down to 360px.
- Non-breaking changes: All existing Playwright test suites (`frontend/e2e/`) must pass with exit code 0.

## Review Focus

1. **Elimination of unsubstantiated percentage claims:** Verify no fake statistical percentages (`99.8%`, `85%`, `94%`, `+38%`) remain in rendered landing components. (Tested in Task 1)
2. **Action button contrast and semantic token decoupling:** Verify primary CTAs across Landing and Auth use Rezekify Teal rather than Emerald neon. (Tested in Task 2)
3. **Visual chat bubble consistency:** Verify user message bubble in the auth and CTA mockups matches the real application's `bg-zinc-800` rather than bright emerald green. (Tested in Task 2)
4. **Mobile navbar clearance:** Verify no element truncation or horizontal overflow occurs on 360px and 390px viewports. (Tested in Task 3)
5. **End-to-end regression validation:** Verify `master-live-journey.spec.ts` passes uninterrupted against live port 80. (Tested in Task 4)

---

### Task 1: Prune Landing Page AI Slop & Vanity Metrics

**Files:**
- Modify: `frontend/src/components/landing/FeatureSection.tsx:140-155`
- Modify: `frontend/src/components/landing/BenefitSection.tsx:15-65,185-215`

**Interfaces:**
- Consumes: Existing section layout components
- Produces: Factual, deterministic copy without synthetic percentage claims

- [ ] **Step 1: Inspect current rendered text in FeatureSection and BenefitSection**

Run: `node -e "const fs=require('fs'); console.log(fs.readFileSync('frontend/src/components/landing/FeatureSection.tsx','utf8').includes('99.8%'))"`
Expected: Output `true`

- [ ] **Step 2: Replace fake 99.8% badge in `FeatureSection.tsx`**

In `frontend/src/components/landing/FeatureSection.tsx`:
Replace line 146 badge:
```tsx
<span className="text-[10px] font-bold text-teal-600 dark:text-teal-400 bg-teal-500/15 px-2.5 py-0.5 rounded-full">
  Otomatis
</span>
```

- [ ] **Step 3: Replace vanity metrics in `BenefitSection.tsx` with factual engine features**

In `frontend/src/components/landing/BenefitSection.tsx`:
1. Update `benefits` definitions to use factual architectural highlights instead of fake multipliers (`countHemat`, `countKontrol`, etc.):
   - `01 Hemat Waktu`: Highlight `Instan` ("Pencatatan Multimodal")
   - `02 Kontrol Penuh`: Highlight `100%` ("Formula Deterministik")
   - `03 Keputusan Tepat`: Highlight `Harian` ("Simulasi Runway Safe")
   - `04 Target Terlindungi`: Highlight `Terkunci` ("Proteksi Pos & Tagihan")
2. Replace lines 189-214 projection box with:
   - Header: `Mekanisme Mesin Finansial` (badge: `Deterministic Core`)
   - Bar 1: `Pemisahan Kas Bebas vs Pos` (Label: `Alokasi Aman`, progress bar)
   - Bar 2: `Deteksi Komitmen H-7` (Label: `Proaktif`, progress bar)

- [ ] **Step 4: Verify Vitest test passes**

Run: `npm --prefix frontend run test -- src/__tests__/LandingPageIcons.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add frontend/src/components/landing/FeatureSection.tsx frontend/src/components/landing/BenefitSection.tsx
git commit -m "fix(landing): prune vanity percentage metrics and align with factual engine features"
```

---

### Task 2: Decouple Action Chrome & Primary CTAs to Rezekify Teal

**Files:**
- Modify: `frontend/src/components/landing/Navbar.tsx:83-88`
- Modify: `frontend/src/components/landing/HeroSection.tsx:76-80`
- Modify: `frontend/src/components/landing/CtaSection.tsx:40-45,85-95`
- Modify: `frontend/src/components/landing/FooterSection.tsx:190-196`
- Modify: `frontend/src/pages/AuthPage.tsx:205-215,290-310,450-465`

**Interfaces:**
- Consumes: Tailwind classes `bg-teal-600`, `hover:bg-teal-500`, `active:bg-teal-700`, `bg-zinc-800`
- Produces: Visual isolation where pure Emerald (`#10b981`) only represents positive financial health

- [ ] **Step 1: Decouple Navbar `Daftar` CTA button in `Navbar.tsx`**

In `frontend/src/components/landing/Navbar.tsx`:
Replace:
```tsx
className="px-5 py-2 rounded-full text-xs sm:text-sm font-bold text-white bg-gradient-to-r from-[#0F766E] to-[#10B981] hover:shadow-lg hover:shadow-[#10B981]/30 transition-all"
```
With:
```tsx
className="px-5 py-2 rounded-full text-xs sm:text-sm font-bold text-white bg-teal-600 hover:bg-teal-500 active:bg-teal-700 shadow-md shadow-teal-950/30 transition-all"
```

- [ ] **Step 2: Decouple Hero `Mulai Sekarang` button in `HeroSection.tsx`**

In `frontend/src/components/landing/HeroSection.tsx`:
Replace:
```tsx
className="px-8 py-3.5 rounded-full text-sm font-bold text-white bg-gradient-to-r from-teal-600 to-emerald-500 shadow-lg shadow-emerald-500/25 hover:shadow-xl hover:shadow-emerald-500/40 hover:-translate-y-0.5 active:translate-y-0 transition-all duration-300 flex items-center gap-2 group"
```
With:
```tsx
className="px-8 py-3.5 rounded-full text-sm font-bold text-white bg-teal-600 hover:bg-teal-500 active:bg-teal-700 shadow-lg shadow-teal-950/30 hover:-translate-y-0.5 active:translate-y-0 transition-all duration-300 flex items-center gap-2 group"
```

- [ ] **Step 3: Decouple CtaSection CTA button and user mockup bubble in `CtaSection.tsx`**

In `frontend/src/components/landing/CtaSection.tsx`:
1. Primary button: Replace `bg-gradient-to-r from-[#0F766E] to-[#10B981]` with `bg-teal-600 hover:bg-teal-500 active:bg-teal-700 text-white shadow-lg shadow-teal-950/30`.
2. Mockup user bubble: Replace `bg-emerald-700 text-white` with `bg-zinc-800 dark:bg-zinc-800 text-zinc-100 border border-zinc-700/60 shadow-md`.

- [ ] **Step 4: Decouple Newsletter submit button in `FooterSection.tsx`**

In `frontend/src/components/landing/FooterSection.tsx`:
Replace:
```tsx
className="absolute right-1 top-1 bottom-1 px-4 rounded-full bg-emerald-500 hover:bg-teal-600 text-white font-bold text-xs transition-all"
```
With:
```tsx
className="absolute right-1 top-1 bottom-1 px-4 rounded-full bg-teal-600 hover:bg-teal-500 active:bg-teal-700 text-white font-bold text-xs transition-all"
```

- [ ] **Step 5: Decouple submit button, tab indicator, and user mockup bubble in `AuthPage.tsx`**

In `frontend/src/pages/AuthPage.tsx`:
1. Tab indicator (lines 292 & 303):
   Replace `bg-gradient-to-r from-teal-700 to-emerald-500` with `bg-teal-600 text-white shadow-md shadow-teal-950/30`.
2. Submit button (line 453):
   Replace `bg-gradient-to-r from-teal-700 to-emerald-500 hover:from-teal-700/90 hover:to-emerald-500/90 shadow-emerald-900/30` with `bg-teal-600 hover:bg-teal-500 active:bg-teal-700 text-white shadow-lg shadow-teal-950/30`.
3. Left mockup user bubble (line 210):
   Replace `bg-emerald-500 text-white` with `bg-zinc-800 dark:bg-zinc-800 text-zinc-100 border border-zinc-700/60 shadow-md`.

- [ ] **Step 6: Live browser inspection with Playwright tool**

Verify via `browser_navigate('http://localhost:80')` and `browser_navigate('http://localhost:80/login')` with `browser_take_screenshot`.

- [ ] **Step 7: Commit**

```bash
git add frontend/src/components/landing/Navbar.tsx frontend/src/components/landing/HeroSection.tsx frontend/src/components/landing/CtaSection.tsx frontend/src/components/landing/FooterSection.tsx frontend/src/pages/AuthPage.tsx
git commit -m "fix(ui): decouple primary CTAs and mockup bubbles to Rezekify Teal and Modern Zinc"
```

---

### Task 3: Mobile Viewport Spacing & Touch Clearance Polish

**Files:**
- Modify: `frontend/src/components/landing/Navbar.tsx:40-92`

**Interfaces:**
- Consumes: Tailwind responsive utility classes (`sm:gap-3`, `px-3 sm:px-5`, `text-xs`)
- Produces: Clean mobile header ergonomics without visual crowding on screens $\le 390\text{px}$

- [ ] **Step 1: Inspect mobile navbar bounding box at 360px and 390px**

Use Playwright MCP `browser_resize(360, 740)` and `browser_navigate('http://localhost:80/')`.
Evaluate computed styles of navbar items.

- [ ] **Step 2: Adjust compact button margins and logo spacing in `Navbar.tsx`**

In `frontend/src/components/landing/Navbar.tsx`:
1. Wrap auth action buttons in `flex items-center gap-1.5 sm:gap-2.5`.
2. Set `px-3 sm:px-4 py-1.5 sm:py-2 text-xs` on `Masuk` and `Daftar` buttons to give comfortable breathing room beside the theme toggle and logo mark.
3. Ensure minimum touch target height $\ge 38\text{px}$ via `min-h-[38px]`.

- [ ] **Step 3: Verify zero layout overflow on mobile**

Run Playwright MCP `browser_evaluate`:
```js
() => document.documentElement.scrollWidth <= window.innerWidth
```
Expected: `true` at width 360px and 390px.

- [ ] **Step 4: Commit**

```bash
git add frontend/src/components/landing/Navbar.tsx
git commit -m "fix(landing): refine mobile navbar padding and touch target clearance"
```

---

### Task 4: Full E2E & Visual Verification Gate

**Files:**
- Test: `frontend/e2e/master-live-journey.spec.ts`

- [ ] **Step 1: Rebuild Docker frontend container to bake all modified assets**

Run: `docker compose build frontend && docker compose up -d frontend`
Expected: Container `rezekify_frontend` up and healthy.

- [ ] **Step 2: Execute Master E2E user journey test against live port 80**

Run: `npm --prefix frontend run test:e2e -- e2e/master-live-journey.spec.ts`
Expected: 1 passed (100% success).

- [ ] **Step 3: Capture final visual verification screenshots**

Use Playwright MCP `browser_navigate('http://localhost:80')`, `browser_resize(1280, 720)`, and `browser_take_screenshot` to verify desktop landing page, mobile landing page, and AuthPage.

- [ ] **Step 4: Commit any remaining adjustments**

```bash
git status
git commit -m "test(e2e): verify landing page and auth portal visual consistency"
```
