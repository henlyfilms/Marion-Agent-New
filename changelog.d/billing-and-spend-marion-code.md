### Fixed

- Use the exact text of a file when a local Ollama model edits it. Before, an edit could damage a file
  that is not UTF-8 text.
- Keep your full request when a long chat with a local Ollama model is shortened. Before, a message
  that you sent during the answer could replace it.
- Keep the message that you sent when a local Ollama model cannot start its answer.
- Keep the model of a local Ollama chat after a restart.
- Read a Claude or ChatGPT session that is still in use. Before, Marion Code could show it as missing.
- Continue the correct session of the Claude and ChatGPT apps when that session used subagents.
- Keep the providers that you switched off in Marion Agent off from the first second after a start of
  Marion Code.
- Open an archived chat again from the session that it continues.
- Keep the line endings of a file when a local Ollama model edits or writes it. Before, a file with
  Windows line endings could get mixed line endings.
- Queue a message that you send while a local Ollama model makes the chat shorter. Before, the message
  got no answer.
- Keep the history of a local Ollama chat when you change to a model that cannot read images. Before,
  old images still counted, and the history could get shorter too early.
- Show Claude on Google Vertex AI, Microsoft Foundry and other clouds as paid per use. Before, this use
  counted as a subscription.

### Security

- Send a saved secret of an MCP server only to the address that it was saved for. When you change the
  address, the form asks for the secret again. Before, the new address got the old secret.
