# Support

This is a volunteer-maintained reference project. Before opening an issue:

1. Read the [README](README.md) and [docs index](docs/README.md).
2. Search existing issues and discussions.
3. Reproduce on a clean clone with `make setup` and include the exact commit,
   `docker compose` version, Node version and relevant logs with secrets
   redacted.

## Where to ask

- **Bug report:** use the bug template. Include a minimal reproduction and the
  request id from the `X-Request-Id` response header.
- **Feature request:** use the feature template and explain the problem before
  the proposed solution.
- **Usage question:** open a discussion if the repository has Discussions
  enabled; otherwise use the question issue template.
- **Security issue:** do **not** open a public issue. Follow
  [`SECURITY.md`](SECURITY.md).
- **Code of Conduct concern:** contact the maintainers privately through the
  channel described in [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md).

## What is not supported

- Production incidents in deployments maintained by someone else.
- AWS account, billing or quota issues.
- Custom forks with local modifications.
- Guaranteed response times: the targets in `SECURITY.md` apply to security
  reports, not general support.

## Maintainers

Ownership is documented in [`.github/CODEOWNERS`](.github/CODEOWNERS). Forks
should replace the placeholder owners with their own team before enabling the
required code-owner review rule.
