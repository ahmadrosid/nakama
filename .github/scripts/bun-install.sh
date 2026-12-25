#!/usr/bin/env bash
# Runs `bun install` for CI with the given extra arguments. Bun does not try
# again when a package arrives cut off ("Integrity check failed", "Fail
# extracting tarball"), so one bad download failed the job. The packages that
# did arrive are in Bun's cache, so a retry fetches only the rest.
set -euo pipefail

for try in 1 2 3; do
  bun install --frozen-lockfile --ignore-scripts "$@" && exit 0
  [[ $try == 3 ]] && exit 1
  echo "bun install failed (try $try), retry in $((try * 5))s"
  sleep $((try * 5))
done
