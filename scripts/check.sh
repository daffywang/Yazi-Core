#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
node -e 'if (process.versions.node.split(".")[0] !== "24") throw Error("Use Node.js 24")'
npm test
npm run demo
npm run doctor
