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
