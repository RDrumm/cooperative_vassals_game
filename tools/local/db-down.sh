#!/usr/bin/env bash
# Stops the local Postgres container. The data stays in the named volume (tools/local/db-reset.sh deletes it).
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

require_docker
compose stop postgres
echo "Postgres stopped. Data is kept."
