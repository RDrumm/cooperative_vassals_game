#!/usr/bin/env bash
# Starts the local Postgres container and waits until it accepts connections.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

require_docker
compose up -d --wait postgres
echo "Postgres is ready: $CV_LOCAL_DATABASE_URL"
