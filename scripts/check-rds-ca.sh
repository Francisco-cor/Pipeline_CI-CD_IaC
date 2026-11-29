#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Fail if certs/rds-ca-bundle.pem is missing, is a placeholder, or is not a
# valid PEM certificate bundle. CI and Docker builds should call this before
# shipping an image that is expected to verify RDS TLS.
set -euo pipefail

BUNDLE="${1:-certs/rds-ca-bundle.pem}"

if [ ! -s "${BUNDLE}" ]; then
  echo "ERROR: ${BUNDLE} is missing or empty." >&2
  exit 1
fi

if grep -qE 'PLACEHOLDER|MIIBEXAMPLE' "${BUNDLE}"; then
  echo "ERROR: ${BUNDLE} is a placeholder, not the AWS RDS trust store." >&2
  echo "Download it from https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem" >&2
  exit 1
fi

count="$(grep -c 'BEGIN CERTIFICATE' "${BUNDLE}" || true)"
if [ "${count}" -lt 1 ]; then
  echo "ERROR: ${BUNDLE} contains no PEM certificates." >&2
  exit 1
fi

# Validate that the first certificate actually parses. openssl is available in
# the node:alpine builder and on GitHub Actions runners.
if command -v openssl >/dev/null 2>&1; then
  first_cert="$(mktemp)"
  trap 'rm -f "${first_cert}"' EXIT
  awk '/BEGIN CERTIFICATE/{capture=1} capture{print} /END CERTIFICATE/{exit}' "${BUNDLE}" > "${first_cert}"
  if ! openssl x509 -in "${first_cert}" -noout -subject >/dev/null 2>&1; then
    echo "ERROR: the first certificate in ${BUNDLE} cannot be parsed by openssl." >&2
    exit 1
  fi
fi

echo "check-rds-ca: ok — ${count} certificate(s) in ${BUNDLE}"
