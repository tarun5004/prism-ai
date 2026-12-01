# Existing homepage: enterprise visual treatment

The owner rejected the separate simplified preview. Keep the existing homepage layout, content, mascot, cursor cubes and interactive learning diagrams. Apply the supplied white/green enterprise direction to those components rather than building another page.

## Responsibilities and boundaries

- `theme-foundation.css`: homepage-only tokens, self-hosted Inter heading hierarchy, readable text, buttons and navigation. JetBrains Mono remains for code and compact technical labels.
- `theme-sections.css`: cards, context/agent panels, onboarding, integrations, delivery and footer. White surfaces by default; green marks focus, selection and actions. Preserve native red/green diff semantics.
- `theme-illustrations.css`: coordinated mascot materials, pointer spotlight, cursor cubes and 3D checkpoints. Retain existing state, pointer/keyboard/touch controls, geometry and reduced-motion behavior.
- Load this treatment after the layout styles. Selectors stay scoped to `.landing`; the existing GitHub Dark workspace and earlier uncommitted review-card improvements stay intact.

## Execution and verification

1. Remove only the rejected prototype component, route, stylesheet and its two prototype tests. Restore the original app routing and feature-catalogue contract.
2. Apply the visual treatment in three focused stylesheets; reuse existing components and locally served fonts without dependencies or model calls.
3. Run existing frontend tests and production build. Inspect desktop/mobile rendering and selected/hover/focus states across the actual homepage, including context tools and architecture checkpoints. Check contrast, overflow, reduced motion and workspace isolation.

No new API state, persistence, retry behavior or infrastructure is introduced. The owner subsequently requested focused commits and a GitHub push; deployment remains outside this change.

## Local verification

- 76 existing frontend checks passed, including the earlier review-card regressions; production build passed.
- Browser checks used a mocked read-only session. Pip greeting, all five context stages, all five agent-tool explanations, all four onboarding steps, showcase expansion, architecture selection and delivery/closing selections worked without API writes or page exceptions.
- Measured primary/selected control contrast was at least 5.22:1 for the tested states. Inter loaded at heading weight 750. Width checks at 1440, 768, 390 and 320 pixels found no page or inspected-component overflow.
- Reduced-motion mode hides the cursor canvas. Entering the workspace retained its GitHub Dark tokens and login gate. These are UI checks, not new model, email or deployment verification.
