### Added

- See API spend apart from the value of subscription use in Usage and Stats. Each turn records if it
  ran on an API key, a plan sign-in, or a free or local model.
- Get a cost for OpenRouter, DeepSeek, Inception, Kimi, Mistral, Pi and custom endpoint models when
  the Marion Code price list knows them. A price that you set in Marion Code now counts in Marion
  Agent too.

### Changed

- Token totals now show Processed tokens, with cache reads, as the main number. Cached and Uncached
  tokens show below it. Marion Code and Marion Agent now count tokens the same way.

### Fixed

- Keep the cost that a provider reports for a turn. Before, Marion Agent dropped some of these costs.
- Estimate a cost when one price is missing, such as the cache write price, and mark it as an
  estimate. A model with no known price stays unpriced and never shows as free.
