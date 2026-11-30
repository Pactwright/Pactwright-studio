#!/usr/bin/env bash
# Stops the stack and deletes its data (database volume, local chain, generated keys): pnpm stack:down
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
STATE="$HERE/.state"
# shellcheck source=lib.sh
source "$HERE/lib.sh"
need docker "Nothing to stop without Docker."
COMPOSE="$(compose_command)" || die "Docker Compose is missing."
$COMPOSE -f "$HERE/docker-compose.yml" --profile verifier down --volumes --remove-orphans
rm -rf "$STATE"
echo "The stack is down and its data is deleted."
