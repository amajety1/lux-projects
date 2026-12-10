#!/bin/zsh
set -eu
project="${0:A:h}"
if [[ ! -f "$project/scripts/connect-google-ads.mjs" ]]; then
  project="$HOME/Desktop/lux/lux-dashboard/apps/lux-yelp-dashboard"
fi
cd -- "$project"
export PATH="$HOME/.nvm/versions/node/v22.16.0/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
exec node scripts/connect-google-ads.mjs --dashboard
