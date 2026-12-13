# Ahrena downloads site

GitHub Pages publishes only `docs/site` through `ahrena-pages.yml`. The site uses relative URLs and requires no server or credentials. The home page detects the operating system and uses browser client hints for architecture when available. Ambiguous architectures remain a manual choice; macOS user-agent text alone cannot distinguish Intel from Apple Silicon. Linux prefers DEB when Ubuntu/Debian is identified, otherwise AppImage. Manual system and architecture selection remains available.

After a stable release is published and its artifacts reviewed, add an entry to `docs/site/releases.json`, newest first. Each release has `version`, `stable: true`, and `assets`. Each asset has `os` (`mac`, `win`, `linux`), `arch` (`x64`, `arm64`), `format` (`DMG`, `EXE`, `AppImage`, `DEB`), the real GitHub release download `url`, the independently verified lowercase SHA-256 in `sha256`, and `validated: true`. Verify anonymous access and the checksum before enabling an asset. Do not add prereleases or unpublished assets. Missing combinations remain unavailable; older entries appear under previous versions.

Screenshots are from an isolated demo profile and must never contain real customer conversations. The current captures use the production web build at `ad3e0b7f1f`.
