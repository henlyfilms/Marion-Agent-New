### Changed

- The Usage panels of Marion Agent and Marion Code now look the same and use the same names and
  numbers. Each has one top bar: Usage, the environment, the providers, the agent (Marion Agent
  only), the period (Past 24h, 7 days, 30 days, 90 days or 1 year), Overview or Limits, the machine
  meter (Marion Agent only), Refresh and Model prices.
- The top of the panel shows two amounts: **API spend** is the money that you paid for API use, and
  **Subscription value** is what your plan use would cost at API prices. Free use and use with an
  unknown bill show on a quiet line and never count as spend.
- The **No cost estimate** box is gone. When some models have no price, the panel shows the amount
  that it knows and a small info button. The info button gives the share of tokens with no price,
  the model names and a **Set model prices** button. In Marion Agent this button opens the price
  list of Marion Code, also when Marion Code is not running yet.
- A row of plan limits above the overview shows the lowest limit of each provider and its pace.
  Select it to open **Limits**. Limits now shows each provider with its accounts in one bar, the
  even-pace line, Ahead, On pace or Under, the part that refills at the next reset and your reset
  credits. **Use reset credit** asks first, as before.
- The overview now has an **Efficiency** card (cache hit, cache savings, cost per 1 million tokens
  and cost per session), a smooth chart with an hourly view for Past 24h, five token figures
  (Processed, Cached, Uncached, Output and Cache savings), cost by type and tokens by type, and
  breakdown tabs for model, agent, skill and day or hour. Select a model to see its details.
- Marion Code usage has a new **1 year** period. You can give it a shortcut in Settings, Keybindings.
- **Past 24h** in Marion Agent now covers the last 24 hours everywhere: the totals, the providers,
  the models, the agents, the sessions and the models with no price. The hourly chart has one area
  for each provider and follows the provider choice.
- The provider choice also shows on **Limits**. Limits hides only the agent and the period.
- A provider whose use has no known price shows **Unpriced** instead of $0.00.
- Provider icons in the row of plan limits and on Limits are light on dark themes. The reset time
  on a limit bar stays readable next to the even-pace line.
