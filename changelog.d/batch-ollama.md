### Fixed

- Send Ollama chats straight to Ollama on this Mac. Before, Ollama models went through OpenCode,
  and some models failed with "no user query found in messages" after 10 retries. Saved agents
  that use an Ollama model move to the new route and keep their model.
- Keep model names such as `huihui_ai/Qwen3.8-abliterated:27b` and `hf.co/owner/repo:quant`
  exactly as Ollama writes them, in the model list, in agent tools and in chats.
- Show a clear message when Ollama is not running or does not have the model, with the
  `ollama pull` command to run.

### Added

- Find the models that Ollama has installed. Marion Agent asks Ollama when it lists models and when
  you open the model picker. When Ollama is not running, the saved models stay. Models that you
  hid stay hidden.
- Add a Refresh button for the models of a custom endpoint.
- Show the Ollama, Qwen, Llama, Gemma and Phi marks in the model picker and in Stats.
