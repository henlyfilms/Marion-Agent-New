# Shared SolidJS UI

`@marion/ui` owns the shared controls and feature components of the app, the preview and Storybook.
Follow the SolidJS and design-token rules in
[renderer instructions](../../src/renderer/AGENTS.md). To pick a control, read
[the UI foundation](../../docs/ui-foundation.md#which-component-to-pick).

- Primitives live in `src/`. Feature components and their local interaction logic live in
  `src/features/<domain>/`, and each has an explicit package subpath. Shared display models live in
  `src/data.ts`.
- Receive data and actions through typed props and callbacks. Application contexts, storage, IPC and
  platform controllers stay in the renderer: no imports of application code and no `window.marion`.
  Put a platform feature in a typed content slot or an adapter, not in an environment check.
- The one exception is interface text: call `useText()` from `@marion/ui/text` for `t`, `format` and
  `errorMessage`. Do not add a `t` prop. See [docs/i18n.md](../../docs/i18n.md).
- When you share a component, move it. Do not copy it.
- Keep existing markup, styles and behavior unless the owner asks for a design change.
- Shared feature CSS lives here, and the app stylesheet imports it in a fixed order that is the cascade.
  `features/conversation/conversation.css` is an ordered manifest of the files in its `styles/` folder.
  Do not import those files separately or change their order.
