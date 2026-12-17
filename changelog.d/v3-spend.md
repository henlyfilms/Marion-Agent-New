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
- Free and local models, such as Ollama, now always cost $0. They no longer show as unpriced, and a
  price list entry with the same name no longer adds cost.
- Usage and Stats now show the same spend. Both use your prices and the price list in the same way.
- A turn on an added account now gets the billing of that account. Before, the default account
  decided if the turn was API spend or plan use.
- Claude cache writes now cost 1.25 times the input price for 5 minute writes and 2 times for 1 hour
  writes, when Claude tells us which kind it wrote.
- Reading the Marion Code price list no longer slows the app. The app now reads it in the
  background.
- Stats now shows API spend and subscription value on their own line, and long card text wraps.
  Before, the card cut this text off.
