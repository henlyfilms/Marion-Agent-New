### Changed

- Show in Billing how much you used a plan since the first day of the month when its billing date is not known. Before,
  the row showed no use, which was always so for Google AI.

### Fixed

- Show the plan usage of Gemini again in the Overview and in Limits. Before, Gemini disappeared from Usage when Google's
  service did not answer one time, and it could stay away until you started Marion Agent again.
- Read the plan usage of Gemini again in Marion Code when Google's service hangs. Before, one failed try left the row
  empty.
- Read the limits of Gemini at once when you press refresh after a failed read. Before, the button did nothing for up to
  an hour.
