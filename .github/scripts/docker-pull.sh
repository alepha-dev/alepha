#!/usr/bin/env bash
# Pull an image from a public registry, trying three times: one 403 or 5xx of
# Docker Hub would otherwise fail a whole Verify round, since a landing run
# cannot rerun one job (#Q6316). The `docker run` after it finds the image here
# and asks the registry nothing. Fails when every attempt does.
set -euo pipefail

image="${1:?usage: docker-pull.sh <image>}"
attempts=3

for attempt in $(seq 1 "$attempts"); do
  if docker pull "$image"; then exit 0; fi
  if [ "$attempt" -lt "$attempts" ]; then
    echo "docker pull $image failed ($attempt of $attempts), trying again in $((attempt * 5)) s" >&2
    sleep $((attempt * 5))
  fi
done

echo "::error::docker pull $image failed $attempts times" >&2
exit 1
