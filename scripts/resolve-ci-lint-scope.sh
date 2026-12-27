#!/usr/bin/env bash
set -euo pipefail

mode="${1:-base}"
base_sha=""

if [[ "${EVENT_NAME:-}" == "pull_request" ]]; then
  if [[ -n "${PR_HEAD_SHA:-}" ]] && [[ "$(git rev-parse --verify HEAD^2 2>/dev/null || true)" == "$PR_HEAD_SHA" ]]; then
    base_sha="$(git rev-parse HEAD^1)"
  elif [[ -n "${PR_BASE_REF:-}" ]] && git rev-parse --verify "origin/${PR_BASE_REF}^{commit}" >/dev/null 2>&1; then
    base_sha="$(git rev-parse "origin/${PR_BASE_REF}^{commit}")"
  elif [[ -n "${PR_BASE_SHA:-}" ]]; then
    base_sha="$PR_BASE_SHA"
  fi
elif [[ -n "${PUSH_BEFORE_SHA:-}" && "${PUSH_BEFORE_SHA:-}" != "0000000000000000000000000000000000000000" ]] && git cat-file -e "${PUSH_BEFORE_SHA}^{commit}" 2>/dev/null; then
  base_sha="$PUSH_BEFORE_SHA"
elif git rev-parse --verify HEAD~1 >/dev/null 2>&1; then
  base_sha="$(git rev-parse HEAD~1)"
fi

if [[ "$mode" == "base" || "$mode" == "js" ]]; then
  echo "base_sha=$base_sha" >> "$GITHUB_OUTPUT"
fi

if [[ "$mode" == "js" ]]; then
  locales_changed="false"
  if [[ -n "$base_sha" ]]; then
    if ! git diff --quiet --diff-filter=ACMRD "${base_sha}...HEAD" -- \
      'src/renderer/locales/' 'src/renderer/i18n*' 'src/renderer/template.html' 'i18n/' 'scripts/check-locales.js'; then
      locales_changed="true"
    fi
  fi
  echo "locales_changed=$locales_changed" >> "$GITHUB_OUTPUT"
elif [[ "$mode" == "python" ]]; then
  py_list="${RUNNER_TEMP:-/tmp}/changed-py.zlist"
  if [[ -n "$base_sha" ]]; then
    git diff --name-only --diff-filter=ACMR -z "${base_sha}...HEAD" -- '*.py' > "$py_list" || true
  else
    : > "$py_list"
  fi
  if [[ -s "$py_list" ]]; then
    echo "has_files=true" >> "$GITHUB_OUTPUT"
  else
    echo "has_files=false" >> "$GITHUB_OUTPUT"
    echo "No changed Python files to lint."
  fi
elif [[ "$mode" == "rust" ]]; then
  rs_list="${RUNNER_TEMP:-/tmp}/changed-rs.zlist"
  if [[ -n "$base_sha" ]]; then
    git diff --name-only --diff-filter=ACMR -z "${base_sha}...HEAD" -- 'native/acv-native/*.rs' 'native/acv-native/**/*.rs' > "$rs_list" || true
    if ! git diff --quiet --diff-filter=ACMRD "${base_sha}...HEAD" -- \
      'native/acv-native/src/' 'native/acv-native/build.rs' 'native/acv-native/Cargo.toml' 'native/acv-native/Cargo.lock'; then
      echo "has_crate_changes=true" >> "$GITHUB_OUTPUT"
    else
      echo "has_crate_changes=false" >> "$GITHUB_OUTPUT"
    fi
  else
    : > "$rs_list"
    echo "has_crate_changes=false" >> "$GITHUB_OUTPUT"
  fi
  if [[ -s "$rs_list" ]]; then
    echo "has_rs_files=true" >> "$GITHUB_OUTPUT"
  else
    echo "has_rs_files=false" >> "$GITHUB_OUTPUT"
    echo "No changed Rust source files to format-check."
  fi
else
  echo "Unknown CI lint scope mode: $mode" >&2
  exit 1
fi
