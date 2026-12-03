# Shared legacy connector curl header configuration. No secrets in argv.
pf_header() {
  local name="$1" value="$2"
  [[ "$value" != *[[:cntrl:]]* ]] || return 1
  value=${value//\\/\\\\}
  value=${value//\"/\\\"}
  printf 'header = "%s: %s"\n' "$name" "$value"
}
pf_auth_config() {
  pf_header Authorization "Bearer $POSTFORGE_WORKER_TOKEN" || return
  if [[ -n ${CF_ACCESS_CLIENT_ID:-} && -n ${CF_ACCESS_CLIENT_SECRET:-} ]]; then
    pf_header CF-Access-Client-Id "$CF_ACCESS_CLIENT_ID" || return
    pf_header CF-Access-Client-Secret "$CF_ACCESS_CLIENT_SECRET" || return
  fi
}
