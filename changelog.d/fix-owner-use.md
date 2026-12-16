### Added

- Show the weekly limit of each Claude model that has its own limit, such as Fable, under Claude on the Usage page, in
  the usage card and in Settings > Providers.

### Changed

- Show only the Gemini limits of Antigravity. The "Claude and GPT models" rows are gone from each place that lists
  limits.
- Put the agent, cost and tokens, and time range controls of the Usage page above the report that they change. The
  selection slides, and the old report stays until the new one is ready.
- Show the providers on the Usage page in full rows of equal height, without an empty place.
- Show one calm message with a "Show tokens" button when the models of a range have no known price.
- Line up the numbers, small charts, labels, icons and table columns on the Stats page.

### Fixed

- Open Stats at once with its last numbers. The page no longer starts empty or dimmed, and a failed update in the
  background can no longer leave it waiting.
- Show a clear error with a Retry button when Stats cannot load a time range, and keep the last numbers in view.
- Switch between Activity and Share, and between 7 days, 30 days and All time, without a jump of the page.
- Open the Usage page at its top. It sometimes opened scrolled down.
- Keep the standard model of each provider in the default model list in Settings > Models, also when the account does not
  list it. After a change it was not possible to choose it again.
- Show the full name of each limit, such as "Weekly · Fable", in the usage card.
