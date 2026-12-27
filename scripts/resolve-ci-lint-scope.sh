#!/usr/bin/env bash
set -euo pipefail

strip_cr() {
  printf '%s' "${1//$'\r'/}"
}

mode="$(strip_cr "${1:-base}")"
event_name="$(strip_cr "${EVENT_NAME:-}")"
pr_head_sha="$(strip_cr "${PR_HEAD_SHA:-}")"
pr_base_ref="$(strip_cr "${PR_BASE_REF:-}")"
pr_base_sha="$(strip_cr "${PR_BASE_SHA:-}")"
push_before_sha="$(strip_cr "${PUSH_BEFORE_SHA:-}")"
github_output="$(strip_cr "${GITHUB_OUTPUT:-}")"
runner_temp="$(strip_cr "${RUNNER_TEMP:-}")"
if [[ -z "$runner_temp" ]]; then
  runner_temp="/tmp"
fi
base_sha=""

if [[ "$event_name" == "pull_request" ]]; then
  if [[ -n "$pr_head_sha" ]] && [[ "$(strip_cr "$(git rev-parse --verify HEAD^2 2>/dev/null || true)")" == "$pr_head_sha" ]]; then
    base_sha="$(strip_cr "$(git rev-parse HEAD^1)")"
  elif [[ -n "$pr_base_ref" ]] && git rev-parse --verify "origin/${pr_base_ref}^{commit}" >/dev/null 2>&1; then
    base_sha="$(strip_cr "$(git rev-parse "origin/${pr_base_ref}^{commit}")")"
  elif [[ -n "$pr_base_sha" ]]; then
    base_sha="$pr_base_sha"
  fi
elif [[ -n "$push_before_sha" && "$push_before_sha" != "0000000000000000000000000000000000000000" ]] && git cat-file -e "${push_before_sha}^{commit}" 2>/dev/null; then
  base_sha="$push_before_sha"
elif git rev-parse --verify HEAD~1 >/dev/null 2>&1; then
  base_sha="$(strip_cr "$(git rev-parse HEAD~1)")"
fi

case "$mode" in
  base)
    echo "base_sha=$base_sha" >> "$github_output"
    ;;
  js)
    echo "base_sha=$base_sha" >> "$github_output"
    locales_changed="false"
    if [[ -n "$base_sha" ]]; then
      if ! git diff --quiet --diff-filter=ACMRD "${base_sha}...HEAD" -- \
        'src/renderer/locales/' 'src/renderer/i18n*' 'src/renderer/template.html' 'i18n/' 'scripts/check-locales.js'; then
        locales_changed="true"
      fi
    fi
    echo "locales_changed=$locales_changed" >> "$github_output"
    ;;
  python)
    py_list="${runner_temp}/changed-py.zlist"
    if [[ -n "$base_sha" ]]; then
      git diff --name-only --diff-filter=ACMR -z "${base_sha}...HEAD" -- '*.py' > "$py_list" || true
    else
      : > "$py_list"
    fi
    if [[ -s "$py_list" ]]; then
      echo "has_files=true" >> "$github_output"
    else
      echo "has_files=false" >> "$github_output"
      echo "No changed Python files to lint."
    fi
    ;;
  rust)
    rs_list="${runner_temp}/changed-rs.zlist"
    if [[ -n "$base_sha" ]]; then
      git diff --name-only --diff-filter=ACMR -z "${base_sha}...HEAD" -- 'native/acv-native/*.rs' 'native/acv-native/**/*.rs' > "$rs_list" || true
      if ! git diff --quiet --diff-filter=ACMRD "${base_sha}...HEAD" -- \
        'native/acv-native/src/' 'native/acv-native/build.rs' 'native/acv-native/Cargo.toml' 'native/acv-native/Cargo.lock'; then
        echo "has_crate_changes=true" >> "$github_output"
      else
        echo "has_crate_changes=false" >> "$github_output"
      fi
    else
      : > "$rs_list"
      echo "has_crate_changes=false" >> "$github_output"
    fi
    if [[ -s "$rs_list" ]]; then
      echo "has_rs_files=true" >> "$github_output"
    else
      echo "has_rs_files=false" >> "$github_output"
      echo "No changed Rust source files to format-check."
    fi
    ;;
  *)
    echo "Unknown CI lint scope mode: $mode" >&2
    exit 1
    ;;
esac
