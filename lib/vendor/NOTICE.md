# Vendored runtime dependencies

- @deepseek-ai/schemastery — bundled verbatim from the host runtime (license: see node_modules/@deepseek-ai/schemastery/LICENSE)
- @deepseek-ai/cosmokit — bundled verbatim (schemastery runtime dependency)

Vendored via the canonical-vendored sync discipline so the plugin resolves its
Config schema on every install shape (symlink dev installs, npm installs)
without bare-import interception.
