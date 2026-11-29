# RDS CA bundle

`rds-ca-bundle.pem` is the official **AWS RDS global trust store**, not a
project-specific certificate. It lets the services verify the TLS certificate
presented by RDS when `DB_SSL_MODE=verify-full`.

- Source: <https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem>
- Downloaded: 2026-11-28
- SHA-256: `90a6f1a7978a1b1b096dca6c57511ca48d3b8cf052f8e704baf358f34ea2f21b`
- Certificates: 114
- License: the certificates are public AWS trust anchors; see the
  [AWS RDS documentation](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.SSL.html).

## Why it is committed

The Docker images copy this file to `/app/certs/rds-ca-bundle.pem`. A build
that silently ships a placeholder cannot connect to RDS with
`rejectUnauthorized: true`, so the bundle is versioned and verified:

```bash
bash scripts/check-rds-ca.sh
```

The check fails when the file is missing, is not a PEM bundle, contains the
string `PLACEHOLDER`, or has no parseable certificate. It runs in CI and can be
part of the local pre-push routine.

## Updating it

```bash
curl -fsSL https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem \
  -o certs/rds-ca-bundle.pem
bash scripts/check-rds-ca.sh
```

Commit the new bundle with the download date and SHA-256 above. Never replace it
with a hand-written certificate or with the system CA path of a developer
machine.
