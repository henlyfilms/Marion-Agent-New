### Fixed

- The Build button in Settings > Linux computers builds the image also when Docker has no buildx component, as with
  Colima from Homebrew. Before, each build stopped at once with "unknown flag: --progress".
