#!/bin/bash
set -euo pipefail

source "${NVM_DIR:-/usr/local/share/nvm}/nvm.sh"
export NVM_SYMLINK_CURRENT=true
nvm install "$(cat .node-version)"
nvm alias default "$(cat .node-version)"
nvm use "$(cat .node-version)"

npm install --global "$(node -p 'require("./package.json").packageManager')"
pnpm install --frozen-lockfile

curl -fsSL https://claude.ai/install.sh | bash

curl -fsSL https://chatgpt.com/codex/install.sh | sh
