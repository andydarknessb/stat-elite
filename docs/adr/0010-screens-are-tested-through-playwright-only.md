# Screens are tested through Playwright only

A screen's behaviour is tested in a real browser: Playwright at 390×844, on Chromium and WebKit in CI. Vitest covers App Core and the pure modules and never renders a screen, so the repo has no jsdom and no component-test library. State that only one screen needs stays in that screen.

## Considered Options

- **A headless module per screen, tested in Vitest:** proposed for the live screen in the December 2026 architecture review. It would put about ten taps in front of about 60 lines, an interface nearly as wide as its implementation, so the complexity would move without shrinking.
- **Component tests on jsdom:** a second way to render every screen, with no layout and no real IndexedDB, which are what the specs check.

## Consequences

- A spec that needs the store to refuse a read or a write patches the IndexedDB prototypes in the page (`e2e/write-failure.spec.ts`, `e2e/screen-seam.spec.ts`, `e2e/sign-out.spec.ts`).
- Logic that can be stated without a screen belongs in `src/core/`, where Vitest reaches it.
