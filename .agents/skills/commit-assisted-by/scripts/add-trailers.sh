#!/usr/bin/env bash

# Copyright 2026 IMAGINARY gGmbH.
# SPDX-License-Identifier: Apache-2.0
#
# Add Assisted-by trailers to HEAD, skipping any HEAD already carries. Used by
# the commit-assisted-by skill in Modes 2 and 3.
#
# Usage:
#   add-trailers.sh --print "Assisted-by: a/b/high" ...
#   add-trailers.sh "Assisted-by: a/b/high" ...
#
# With --print, prints the trailers HEAD is missing (one per line) and exits
# without changing anything. Without it, amends HEAD with the missing trailers;
# exits without amending when HEAD already carries every requested trailer.

# Prerequisites
# - git

set -o errexit
set -o pipefail

print_only=false
if [[ "${1:-}" == "--print" ]]; then
	print_only=true
	shift
fi

if [[ $# -eq 0 ]]; then
	echo "add-trailers.sh: no trailers given" >&2
	exit 2
fi

existing=$(git log -1 --format=%B | git interpret-trailers --parse || true)

missing=()
for trailer in "$@"; do
	if ! printf '%s\n' "$existing" | grep -qixF -- "$trailer"; then
		missing+=("$trailer")
	fi
done

if [[ ${#missing[@]} -eq 0 ]]; then
	exit 0
fi

if [[ "$print_only" == true ]]; then
	printf '%s\n' "${missing[@]}"
	exit 0
fi

args=()
for trailer in "${missing[@]}"; do
	args+=(--trailer "$trailer")
done
git commit --amend --no-edit "${args[@]}"
