# Security policy

## Supported versions

Only the latest `v1.x` release published in GitHub Releases receives security
patches. There are no LTS branches; `main` is the supported branch and every
`v1.x.y` tag comes from a green pipeline.

| Version       | Supported                 |
| ------------- | ------------------------- |
| latest `v1.x` | ✅ patches and advisories |
| older `v1.x`  | ❌ no support             |
| `< 1.0`       | ❌ no support             |

## Report a vulnerability

**Do not open a public issue, pull request or discussion with exploitable
details.** Use the private GitHub Security Advisory channel of the repository
you are running:

1. Open **Security → Advisories → New draft security advisory** (or the
   repository's _Report a vulnerability_ form).
2. Describe impact, affected component, reproduction steps and the version or
   commit.
3. Include a minimal proof of concept if possible. Do not attach real customer
   data, credentials or personal information.
4. If the report involves a secret already present in history, do not paste the
   full value: name the file, commit and secret type, and coordinate rotation in
   the advisory.

GitHub Security Advisories allows private discussion, CVE assignment and
coordinated publication with credit.

If you maintain a fork without Security Advisories enabled, enable them or
publish a private contact address in this file before deploying real data.

## Response targets

| Stage                                   | Target                                  |
| --------------------------------------- | --------------------------------------- |
| Acknowledgement                         | ≤ 3 business days                       |
| Initial triage (severity + scope)       | ≤ 7 business days                       |
| Fix or mitigation for **critical/high** | ≤ 30 days from triage                   |
| Fix or mitigation for **medium/low**    | next planned release                    |
| Public advisory                         | coordinated with the fix and deployment |

Severity is assessed with CVSS v3.1 and the real impact of this deployment (for
example, a diagnostic endpoint already disabled in production lowers severity).
Duplicates and non-exploitable reports get an explanation too.

## Scope

In scope:

- `services/*` (productos, ordenes, stock, gateway) and `packages/shared`:
  JWT/RBAC, input validation, SQL injection, SSRF in the HTTP circuit breaker,
  error handling, audit log.
- `nginx/`, `frontend/`: proxy bypass, headers/CSP, XSS, rate limits.
- `terraform/` and `.github/workflows/`: IAM/OIDC, SSM secrets, S3 state,
  supply chain (Gitleaks/Trivy/SBOM), workflow permissions.
- `migrations/`: idempotency, checksums, database privileges.
- Dependencies and GitHub Actions used by the pipeline.

Out of scope (but we still want to hear about it):

- Theoretical issues with no exploitation path in this repository (for example,
  a CVE in a feature disabled by the default toggles).
- Volumetric denial-of-service against AWS itself (that is AWS Shield/WAF).
- Social engineering, phishing or physical access.
- Testing against an environment you do not own.
- Reports that require a compromised maintainer account without a separate
  privilege-escalation path.

## Do not

- Open a public issue with payloads, tokens, screenshots of secrets or exploit
  steps.
- Test against production without written authorization: no fuzzing, brute
  force, data extraction or resource modification.
- Access other users' data, exfiltrate PII, or delete/alter records.
- Run `terraform apply/destroy`, mutating AWS commands or workflows against an
  account that is not yours.
- Publish details before the advisory is coordinated.

## Repository practices

- JWT (`HS256`/`RS256`) + `reader`/`operator`/`admin` RBAC; fail closed when auth
  is enabled without a verification key.
- Every mutation is written to `audit_log` (actor, role, tenant, resource,
  requestId), best effort and never allowed to break the response.
- Secrets: SSM `SecureString` injected by ECS; GitHub→AWS OIDC without long-lived
  keys. Rotation: `docs/security/rotation.md`.
- Diagnostics (`/metrics`, `/health/details`, `/_circuit`, `/bff/health`) return
  404 in production unless `ENABLE_DIAGNOSTICS=true`, and the production NGINX
  edge blocks them.
- Supply chain: Gitleaks, Trivy filesystem/image, `npm audit --omit=dev`, SBOM
  and provenance; third-party actions are pinned by SHA.
- Threat model and residual risk: `docs/security/threat-model.md`.
- Security decisions: `docs/adr/ADR-002-oidc-github-actions.md` and
  `docs/adr/ADR-007-security-model.md`.

## Safe harbor

We will not pursue legal action for good-faith research that respects this
policy, avoids privacy violations and data destruction, and gives us reasonable
time to fix the issue before disclosure. When in doubt, ask privately first.
