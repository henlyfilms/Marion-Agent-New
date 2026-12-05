### Fixed

- Claude cloud Builders start again. Marion Agent no longer refuses every cloud launch as
  "unverified". It checks the Claude sign-in, Auto mode and GitHub access, then asks you to approve.
- A cloud Builder no longer needs a local clone. Give the repository, and Marion Agent uses a fresh
  checkout from GitHub.
- Marion Agent checks Claude Code again before it says that Claude is signed out.
- Cloud errors now say what to do, for example to run `claude auth login`.
