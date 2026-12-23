# `src/renderer`

The UI uses SolidJS 2, Kobalte 2 alpha (patched), and patched `lucide-solid` and `solid-sonner`. Solid 2
differs from the 1.x that most examples show. Do not trust your memory of these APIs:

- `node_modules/solid-js/CHEATSHEET.md` is the source of truth. Read it before you use a reactive
  primitive that you have not already used in this repository. It has a table from 1.x to 2.
- `.agents/skills/react-to-solid/docs/kobalte-patterns.md` and `corvu-patterns.md`: when you compose or
  type a primitive part.
- `.agents/skills/zaidan/references/`: when you choose a component pattern.

The skills are vendored and show 1.x code. Use their component patterns, not their imports. The
cheatsheet wins.

**Read props in the compute function of a `createEffect`, not in its callback.** The compiler makes a
conditional prop (`a() && b`, `x.y ? a : b`) a getter that creates a memo, and a memo created in an effect
callback throws `PRIMITIVE_IN_EFFECT_CALLBACK` and halts the UI. Use `untrack` in the compute function
when the read must not run the effect again.

To check the UI, use the dev app ([docs/dev-app-testing.md](../../docs/dev-app-testing.md)) or, for an
isolated component, `bun run storybook`. Never check it with `dist/`, a packaged `.app` or a
production build, unless the owner asks for a release check. If the dev app does not start, report that.

## Where a file goes

App-specific domains live in `src/renderer/src/features/<domain>/`, flat except for `stores/`. Shared
feature components live in `packages/ui/src/features/<domain>/`; see
[shared UI instructions](../../packages/ui/AGENTS.md). There is no barrel file.

```
features/<domain>/
  <domain>-context.tsx   the domain context: createSimpleContext provider + use*() pair
  <domain>-scope.ts      the view-side composer, where one exists
  <Domain>*.tsx          entry component and rendered regions, PascalCase
  <domain>-*.ts          DOM-free logic, kebab-case
  <domain>-port.ts       the bridge calls this domain makes
  <domain>.css           the stylesheet partial, @import-ed from styles.css in cascade order
  stores/                one create*Store per concern, plus *-actions.ts command bundles
```

- The context file is always `<domain>-context.tsx`. Never give two files in one folder names that differ
  only in case, such as `sidebar.tsx` and `Sidebar.tsx`: the Mac file system sees one file, and Linux CI
  does not show the problem.
- In new code, a view, context or store calls the `<domain>-port.ts` module, not `window.marion`.
- The app shell, the modules that every feature reads (`navigation.tsx`, `layout.tsx`, `turns.tsx`,
  `providers.tsx`) and the base stylesheets in `styles/` stay outside a feature. A helper or component
  goes into a feature folder when only that feature reads it. When two domains share it, keep it flat;
  do not import it sideways out of one of them.
- `styles/app-shell.css` ends in a theme layer for all domains. Keep it whole.
- `preview/` holds the mocks of the IPC surface, which Storybook also uses.

## Reactive state

- Prefer one `createStore` per concern over a row of `createSignal` calls. Fields that change together are
  one record: a saved-and-draft pair, `data`/`loading`/`error`, or several `Record`s keyed by the same
  `agentId`. Parallel signals let a screen hold states that the product does not have, and a write to a
  map in a signal runs every consumer of every key again.
- `createSignal` fits an element ref, one measurement, one boolean, and a record that you always replace
  whole.
- A store that a module or hook exports keeps its setter private behind named mutations, as
  `app-stored-values.ts` does. Inside a component, write the field where it changes:
  `setPanels((state) => { state.x = value; })`. Do not add a function whose whole body is that line.
- Import stores from `solid-js`; there is no `solid-js/store`. A store never holds a `Map` or `Set`. Put
  the collection in a signal and replace it with a copy.

## Component reuse

Search for an existing component, hook, style, utility or story first. Extend a primitive in
`packages/ui/src` rather than copy one into a feature, and update its story when it gets a new state. The
[Zaidan catalog](https://zaidan.carere.dev/docs/components) is a source of patterns, not a dependency:
adapt its source to this repository.

A story that shows a feature in context renders the real `App` (`MarionPlayground`, or `PrototypeApp`
from `stories/prototype-support.tsx`) or the real container, such as `ServerSettingsStory` or
`StoryConversation`. Do not build a copy of the shell, a header, a sidebar, a settings menu or a composer:
a copy keeps the old design when the app changes. Delete a prototype story when its decision is made.

## Design system

- `packages/brand/src/tokens.css` is the palette. Use the closest semantic `--marion-*` token, including
  opacity variants, not a literal. Add a token only for a new semantic role, and add it there.
- A token whose dark value does not read on a light canvas also needs a value in `tokens-light.css`. A
  surface that stays light in both themes uses the `paper-*` tokens, not the inverted `*-on-light` ones.
- Use an existing `lucide-solid` icon, through `@marion/ui`, before you add an inline SVG. Give the reason
  for a custom icon in the PR.
- `bun run check:ui` rejects native controls, direct Kobalte or Lucide imports, and literals for colour,
  size, radius and transition. Its budgets are zero. Never raise one.

## Waiting in a renderer test

`*.test.tsx` renders JSX in jsdom. `*.dom.test.ts` needs a DOM but no component. If plain logic needs
one of them, separate the logic from the DOM first.

- Wait with `await screen.findByRole(role, { name })`. Use `vi.waitFor(() => expect(spy)...)` only for a
  call with no visible change, such as an IPC invoke.
- For a debounce or a poll interval, use `vi.useFakeTimers()` and `vi.advanceTimersByTime(n)`.
- Never raise a `vi.waitFor` timeout to make a test pass. Find the event to wait for, or add one.
- Do not test animation timing. Show it in a Storybook story.
