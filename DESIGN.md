---
name: Zarqa ERP Web
description: Batik Indigo, an operate-mode finance and production dashboard on warm cream with an indigo rail.
colors:
  cream-ground: "#f6f1e6"
  paper: "#fffdf8"
  warm-line: "#ddd5c2"
  ink: "#1c2233"
  ink-soft: "#565d70"
  indigo: "#1d2b53"
  indigo-mid: "#2d4a9a"
  soga: "#8a4b2a"
  good: "#2f7d4f"
  bad: "#b3382c"
  warn: "#9a6a0c"
  sidebar-text: "#e9e4d6"
  sidebar-accent: "#2a3c70"
  sidebar-ring: "#8fa3d9"
  notice-warn-bg: "#fbeccb"
  notice-warn-border: "#e0b75a"
  notice-warn-text: "#5f4206"
  notice-bad-bg: "#f8dfdb"
  notice-bad-border: "#dd9a92"
  notice-bad-text: "#7a231a"
typography:
  display-figure:
    fontFamily: "Public Sans, system-ui, sans-serif"
    fontSize: "1.875rem"
    fontWeight: 700
    lineHeight: 1.1
    letterSpacing: "-0.01em"
  page-title:
    fontFamily: "Public Sans, system-ui, sans-serif"
    fontSize: "1.5rem"
    fontWeight: 700
    letterSpacing: "-0.025em"
  title:
    fontFamily: "Public Sans, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 600
  body:
    fontFamily: "Public Sans, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
  label:
    fontFamily: "Public Sans, system-ui, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 500
  caption:
    fontFamily: "Public Sans, system-ui, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 400
rounded:
  card: "0.75rem"
  notice: "0.625rem"
  tile: "0.5rem"
  pill: "9999px"
spacing:
  card-padding: "20px"
  grid-gap: "16px"
  section-gap: "20px"
  row-gap: "6px"
components:
  card:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.card}"
    padding: "{spacing.card-padding}"
  card-indigo:
    backgroundColor: "{colors.indigo}"
    textColor: "#ffffff"
    rounded: "{rounded.card}"
    padding: "{spacing.card-padding}"
  tile-link:
    backgroundColor: "{colors.cream-ground}"
    textColor: "{colors.ink}"
    rounded: "{rounded.tile}"
    padding: "12px"
  notice-warn:
    backgroundColor: "{colors.notice-warn-bg}"
    textColor: "{colors.notice-warn-text}"
    rounded: "{rounded.notice}"
    padding: "12px 16px"
  notice-bad:
    backgroundColor: "{colors.notice-bad-bg}"
    textColor: "{colors.notice-bad-text}"
    rounded: "{rounded.notice}"
    padding: "12px 16px"
---

# Design System: Zarqa ERP Web

## Overview

**Creative North Star: "The Batik Ledger"**

An operate screen for a Muslim-fashion producer: warm cream ground like unbleached cloth, a deep indigo rail and cash card like a dyed bolt, soga brown held in reserve as a secondary accent. Cards are paper-white on cream with one warm 1px line. Numbers are the content: large, bold, tabular, explained in plain Indonesian beneath. Estimates and facts must read as different things.

The system refuses the generic white-card grid with one lone blue accent, gradients, and nested cards. Depth comes from tone and line, not shadow.

**Key Characteristics:**
- Cream ground, paper cards, 1px warm border, no shadows.
- Indigo is the weight: sidebar and the single cash card per screen.
- One sans (Public Sans, variable 100-900, self-hosted), tabular numerals everywhere under `.zq`.
- Color states carry meaning (green fact-good, red bad, amber caution); never decoration.
- Indonesian everyday wording; every headline figure has a one-line plain explanation.

## Colors

Cream and indigo with soga as quiet secondary; state colors are reserved for meaning.

### Primary
- **Dyed Indigo** (#1d2b53): sidebar, the cash card, deep emphasis. Also `--sidebar`.
- **Indigo Mid** (#2d4a9a): focus rings, hover borders on tiles, normal stock bars, `--sidebar-primary`.

### Secondary
- **Soga Brown** (#8a4b2a): defined as `--zq-soga`; reserved secondary accent. Not yet used in the dashboard or keuangan markup.

### Neutral
- **Cream Ground** (#f6f1e6): page background (`--background`) and recessed tiles inside paper cards.
- **Paper** (#fffdf8): card surface.
- **Warm Line** (#ddd5c2): all card, tile, and divider borders.
- **Ink** (#1c2233): body text. **Ink Soft** (#565d70): labels and secondary copy.
- **Sidebar Text** (#e9e4d6), **Sidebar Accent** (#2a3c70), **Sidebar Ring** (#8fa3d9): rail states.

### State
- **Good** (#2f7d4f), **Bad** (#b3382c), **Warn** (#9a6a0c). Warn and bad also have tinted notice fills (see tokens).

### Named Rules
**The One Indigo Card Rule.** Only the cash card is filled indigo on a page; every other card is paper.
**The State Means Something Rule.** Green, red, and amber appear only for profit/loss, pending/critical, and caution; never as decoration.

## Typography

**Font:** Public Sans (self-hosted woff2, latin and latin-ext, weights 100-900), fallback system-ui. One workhorse family; no display face.

### Hierarchy
- **Figure** (700, 1.875rem, 1.1, -0.01em): headline money and pcs values (`.zq-figure`, `text-3xl`). Step counts use 1.5rem.
- **Page title** (700, 1.5rem, tracking tight): one per page.
- **Title** (600, 1rem): card headings.
- **Body** (400, 0.875rem): rows, descriptions.
- **Label** (500, 0.8125rem, Ink Soft): `.zq-label` above a figure.
- **Caption** (0.75rem, Ink Soft): timestamps, helper lines.

### Named Rules
**The Tabular Rule.** Money and counts use tabular numerals (set on `.zq`) so columns align.

## Layout

Cards sit on a 16px grid gap (`gap-4`), sections stack with 20px (`mb-5`), card padding 20px (`p-5`). Top row is three equal columns at `lg` (cash, profit, shipments); production flow plus stock is `1.3fr / 1fr` at `xl`; lists collapse to 1 column on phones. Definition rows use `space-y-1.5` with label left, value right. Compact density mode shrinks padding globally via `[data-density="compact"]`.

## Elevation & Depth

Flat. Depth is tonal (cream ground, paper card, recessed cream tile inside a card) and a 1px Warm Line border. No shadows on `.zq` surfaces.

## Shapes

Cards 12px, notices 10px, inner tiles 8px, status badges and stock bars fully rounded (pill). Borders always 1px.

## Components

### Cards
Paper surface, Warm Line border, 12px radius, 20px padding. The cash card uses Dyed Indigo fill, white text, white/70 secondary text.

### Tile Links
Recessed cream tiles inside a card with 1px Warm Line border; hover swaps border to Indigo Mid. Used for production stages and attention items.

### Notices
Amber (`.zq-notice-warn`) and red (`.zq-notice-bad`) tinted bands with matching border and dark text, placed above content when data is suspect; carry a link to the fix.

### Buttons and Controls
Always the shadcn-svelte `Button` (outline for secondary, default for primary add actions). Text links are underlined, semibold, with a trailing arrow icon.

### Stock Bar
8px-high pill track in cream, fill Indigo Mid normally, Warn when low, Bad when critical.

### Focus
`.zq-focus`: 2px Indigo Mid outline, 2px offset.

## Do's and Don'ts

### Do:
- **Do** put cream (#f6f1e6) behind paper (#fffdf8) cards with a 1px #ddd5c2 border and 0.75rem radius.
- **Do** write a plain-Indonesian line under every headline figure, and label estimates "(estimasi)".
- **Do** use Public Sans with tabular numerals for all numbers.
- **Do** use `Button` from `$lib/components/ui/button` and `.zq-focus` on custom links.

### Don't:
- **Don't** fill more than one card indigo per page.
- **Don't** add shadows, gradients, or nested cards to `.zq` surfaces.
- **Don't** use green, red, or amber as decoration.
- **Don't** treat the hatching class (`.zq-hatch`) as shipped: it is defined but unused on Dashboard and Keuangan, so estimates are currently marked in words only.
