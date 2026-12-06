### Fixed

- An agent now needs your approval to push the current branch with `git push origin @`, or to push a version tag such as `v1.2.3`.
- Cloud Builders now accept a GitHub clone whose address includes a user name, a token or a port.
- An Ollama endpoint without `/v1` in its address now shows when a model is loading.
- If desktop notifications were off when an update arrived, the update notice now shows after you turn them on.
- Builder stop errors and the skill restore error now use the standard Marion Agent text.
