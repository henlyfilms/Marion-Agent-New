### Fixed

- Start Gemini and its chats again after 3 seconds when Google's service hangs. Before, they could wait a
  minute or more. Marion Agent stops the try that hangs and starts a new one, up to five times.
- Send a message after 5 seconds at most when a provider is slow to tell how much of your plan is used.
  Before, the message could wait up to 30 seconds.
