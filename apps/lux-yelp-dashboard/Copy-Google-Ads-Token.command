#!/bin/zsh
set -eu
cd -- "${0:A:h}"
export PATH="$HOME/.nvm/versions/node/v22.16.0/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
exec node scripts/connect-google-ads.mjs --copy-refresh-token
