# [1.15.0](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/compare/v1.14.0...v1.15.0) (2026-12-01)


### Bug Fixes

* **audit:** record aborted mutations and the created resource id ([6b5cf2e](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/6b5cf2e669332270b26356a705206de4e1a16d86))
* **cache:** share Redis with ordenes and disable caching without it ([9511a75](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/9511a7565e1d90402ff53665a95d12a244511d61))
* **canary:** fail manual probes without a URL and document the skip ([c6a75a0](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/c6a75a01a8fa6e4c6ccf7e305ede16c22dc23095))
* **ci:** gate terraform checks on pushes as well as pull requests ([0686028](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/0686028d0d32daf3a6cdaad5e7398c33978c8572))
* **ci:** keep terraform checks on pull requests only ([e8408ba](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/e8408ba52468e11ae7380c9638713366d1c15b0b))
* **ci:** make AWS deployment opt-in and keep CI green without AWS ([ca0dc06](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/ca0dc06a3cb75cfc1bd2159ae6e82f6f731e3765))
* **ci:** scan the full git history for secrets on main pushes ([e0ae09f](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/e0ae09f282827c16d8149da48e4bf05e2d1b3466))
* **ci:** treat certificate changes as code for the audit and build gates ([b6f0b73](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/b6f0b7382805ba6b62a088fd68e79290a775951b))
* **ci:** verify the actionlint download checksum ([b0d668c](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/b0d668c28f7ea5fb517beee74d31a9147d6c414c))
* **compose:** drop capabilities, enforce read-only roots and add limits ([b1137e9](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/b1137e9e595eab3952ae3a182bce5ac665a53377))
* **db:** size the connection pool explicitly per service ([5f08379](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/5f083794ff5337490df6b5f67feab9b2229bae7d))
* **dx:** make the local security scan fail on findings ([4cf515e](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/4cf515e886384e5a1c06aeb5b8dcda2fff015ad4))
* **dx:** stop pruning unrelated Docker volumes ([bc4e0a2](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/bc4e0a287778dbea6c7d9914109b2d088514a30f))
* **errors:** map deadlocks and capacity failures to retryable 503 ([b81df6f](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/b81df6fdb999beec9fa83b73084d737520bbebfc))
* **iam:** remove terraform state permissions from the deploy role ([86668c9](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/86668c9b592fab48370b2f663edbec17b297affa))
* **metrics:** bound the route label for unmatched requests ([09b0e8d](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/09b0e8d28d87ddf634ac94d175db578ff641c5be))
* **oidc:** pin environment tokens to the trusted workflows on main ([42971f1](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/42971f1519322d7636fb506ef0cc257af0000d05))
* **ordenes:** lock products before inserting the order row ([10e1b0b](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/10e1b0b8aef09c8f570d8ee0dc7660dea1db8f1e))
* **productos:** cap the cacheable pagination offset ([3fbc5f2](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/3fbc5f2dcc2f1796c3735e81b823e19b1219426d))
* **scripts:** make the manual build portable and amd64-pinned ([e8546fa](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/e8546fa9c21bbed6ccc5a4f2d02b0d7a3ed65aea))
* **teardown:** validate dispatch inputs before touching AWS ([0cc5f68](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/0cc5f68a2db309e92f750c725f8a9865a0c09228))
* **terraform:** accept a null WAF log retention on Terraform 1.9 ([123290b](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/123290b8a43de1424b1c1705d078bdf94c52811f))
* **terraform:** pass enable_redis to the compute module ([1bd83ae](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/1bd83ae926c050ab15a1e419e9c192f698855dfe))
* **terraform:** point the ALB target group at readiness ([d1485e5](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/d1485e52b5eaf444786e4e228b26a9eba345b1c5))
* **terraform:** require the production inputs through environment variables ([22515e6](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/22515e677ec7f1b9e0a382d8e3ef64b264207a70))
* **tracing:** instrument only the libraries the stack uses ([53127c0](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/53127c0ac04dfacbf04c0db427b6bdb032fa13c0))


### Features

* **auth:** require an expiry claim in JWTs ([425b137](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/425b1377798f33b4dcc00e26ea4b63593cac42de))
* **db:** add retention indexes for events ([4eed4a5](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/4eed4a5ef9e080727a5a0518faa515d9e2118ee4))
* **ops:** add a batched, dry-run-by-default retention job ([f761fb6](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/f761fb64767e8946b2d2fdc52e735604fe3411c3))
* **terraform:** add optional ALB access logs ([9aa0b9a](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/9aa0b9aba3ad162fec5e0eda7d481cc73fe49998))
* **terraform:** export RDS logs and enable enhanced monitoring ([28c0287](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/28c0287b5d838f4060aad6f379e09ee3bf466f4c))
* **terraform:** send WAF logs to CloudWatch ([301474f](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/301474f77484ebc1851de5ec2ee91ab8d3f208d8))


### Performance Improvements

* **nginx:** reuse upstream connections ([c3ababf](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/c3ababfed1242b312198bb08ac357997e92f4094))
* **ordenes:** verify products concurrently before the transaction ([04e9ede](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/04e9ede46ce22ee324deaf5c3e3fed252ef96370))

# [1.14.0](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/compare/v1.13.0...v1.14.0) (2026-11-29)


### Bug Fixes

* **cache:** true LRU eviction, write mirroring and single-flight wrap ([aaf4f5c](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/aaf4f5c24ddf3b01e2f20ab318de5376f7e7387a))
* **ci:** avoid set -e exiting the required-check aggregator ([e5f0658](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/e5f06580ff5a949b6cb5872c671bf9093e76717b))
* **ci:** download actionlint from the versioned tag ([668a0f5](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/668a0f561068e7a233af935919e3e3438cc4f5b5))
* **ci:** make Trivy gates deterministic and resolve the local BFF upstream ([481bd52](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/481bd52493a3293df64e9571a838043b7f41cadd))
* **ci:** pass test files, not a directory, to node --test ([0ab7500](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/0ab7500d85d96431767740f17bdd294613fe1c53))
* **circuit:** allow one half-open probe and ignore stale results ([8e1b6c9](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/8e1b6c997f70433e3aafec9f42ad4c14bfd504aa))
* **ci:** require pg lazily in the data-model check ([68b97e1](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/68b97e1263c6f6dbe5974e68a48511c4f9d4f94f))
* **compose:** stop publishing Redis and add init/health checks ([10c6982](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/10c6982af0420ceb53c627d1d747c486866acbc0))
* **dx:** make the hot-reload stack actually install dev dependencies ([58eae98](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/58eae98a5b3822463498dbaf9c29d43e67238cc7))
* **edge:** block _circuit diagnostics and forward proto headers ([604e828](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/604e828ddd0a0fe66c5336801599fbe9eb35bebd))
* **edge:** re-resolve compose upstreams after container recreation ([ef69037](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/ef69037ef9117441353308ddd0aabbef77bd0e83))
* **gateway:** return 503 for upstream outages instead of 500 ([f0e62e9](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/f0e62e9fdfb4fa310e5eab91a71dd319a71148a9))
* **health:** return 503 from readiness when a dependency is down ([4790163](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/47901637e5615a0514c24027bc43d2ec424f4ce9))
* **logger:** redact secrets and prevent core-field override ([ab44b50](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/ab44b50c033bd0c500fdf908f80bb2dbe84f3c80))
* **metrics:** resolve route labels at response time and guard aborts ([4cdbb04](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/4cdbb04567ba10294d79de2c00321c3ecea41b31))
* **migrations:** create the stock triggers per table ([a4b2f08](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/a4b2f0816c1e20323b2db00aac9ed26bdc4c2f88))
* **migrations:** harden locking, connectivity and history checks ([cacd682](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/cacd682eb2ed54ec3add969ada82390b7e3ed789))
* **nginx:** re-resolve every compose upstream ([fee0b20](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/fee0b2016c924705272a58b3b4b79eb1df53b5cb))
* **ordenes:** classify HTTP fallback errors without masking a non-string message ([4f3849d](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/4f3849d988ab5a9762cd33cc1ca750620db761d6))
* **ordenes:** keep the BFF producto aggregation on a database fallback ([bb88a27](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/bb88a27032f8b9f01ce56b84a7216985a5f9d710))
* **pagination:** emit relative Link headers and preserve filters ([d061957](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/d061957a7e7db0921e0da140514788f737b099d1))
* **queue:** terminate exhausted outbox events and drain in-flight work ([ce1132d](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/ce1132d5eff9cc15b7f642231a32f514b8a78f70))
* **security:** replace placeholder RDS CA with the AWS global bundle ([e7662e2](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/e7662e2e889931ccecdeefc70c20e516557e745a))
* **stock:** enforce an append-only ledger and reconcile opening balances ([2bb146b](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/2bb146b6bf4f9e80380f91151932e63a6c216dfb))
* **stock:** invalidate every product in a multi-line order event ([cc3cef2](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/cc3cef297f34cc9885f81c23a3bdd28fc8c0af32))
* **stock:** use one rollback path and guard trigger message mapping ([fab2ed2](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/fab2ed21343ed61272d3d6105effd4706be26220))
* **supply-chain:** make ECR immutable and stop pushing latest ([fabf2f9](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/fabf2f9b3afbb8c172548461b348e54d1288555e))
* **terraform:** encode DB credentials and scope secret access ([303ebbe](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/303ebbe28b4e10de8ac281075322b0cd0d633240))
* **tracing:** use the OTel 2.x resource factory ([46f82bf](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/46f82bf1bbb2efab95770825edbc9f648f7a35c9))


### Features

* **auth:** enforce JWT_ISSUER and JWT_AUDIENCE when configured ([2fc312c](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/2fc312c2fcbc47e6e6765fca2a796b792c50fa7e))
* **compose:** add an optional Jaeger tracing profile ([0969d83](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/0969d83c1e3fac1e26364063b6d33e260527440b))
* **db:** add explicit DB_SSL_MODE with validated CA loading ([62ffef3](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/62ffef36cedf5639217e20ff92839c4ea243a378))
* **dx:** add a preflight, a devcontainer and migration/doc guards ([f90f9d4](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/f90f9d4226f68c26e2ae78e55f5910bad8b186f0))
* **frontend:** make the dashboard same-origin, resilient and accessible ([ac8de2d](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/ac8de2d3e74fba36c9c18290e8bc9330717a3661))
* **idempotency:** scope keys by principal and add leases ([b957c2d](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/b957c2db78faf7fefe92e89c0bdabbaf99abb598))
* **ordenes:** add line items with price snapshots and enforced totals ([8540456](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/8540456596fc86841c2310c0e72cb47494ac3a00))
* **terraform:** harden ECS runtime and remove author-specific inputs ([ddd7337](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/ddd7337586ed971f6cc4fde9cf80d5f2f20d1811))
* **terraform:** separate the plan/teardown role from deploy ([ba11e9b](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/ba11e9b434c4c3ac0b0a45f1284d351d74ef9226))

# [1.13.0](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/compare/v1.12.0...v1.13.0) (2026-11-14)


### Bug Fixes

* **ci:** build migrations image from the repo root ([6fb326f](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/6fb326fcdaf88cf45aebb8385eb51a99cec7505b))
* **ci:** keep smoke and canary on public health endpoints ([205b567](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/205b567489cad13991c68b8e52055573ffe7cec2))
* **deps:** clear high/critical production CVEs ([682c99d](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/682c99d7ba6b2585b8c91be10cf68d50957c6935))
* **dx:** keep DB-backed shared test out of test-unit ([0552d3d](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/0552d3dbdfb72c2d97e7d97bc21aa95d918fa988))
* **ecs:** use loopback sidecar URLs and liveness healthchecks ([18dba48](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/18dba4839f999dba9f250f3c232ebc548fd07a2e))
* **governance:** align ruleset merge methods and make pre-commit portable ([2ee05f1](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/2ee05f1580d151931ccbbbc92c30525e82228500))
* **governance:** link bug reports to the private advisory channel ([a68e719](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/a68e7198a8da357b007299c255d1e4e1452a7f1d))
* **migrations:** checksum applied files and resolve the duplicate 007 ([83e9f3d](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/83e9f3d00d8f8bc284ef8c1c6666d5197d63bdf3))
* **orders:** reserve stock atomically and compute totals server-side ([13f2ca0](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/13f2ca0aaccced1ffd63968ce1b63b3cce0ce5ba))
* **productos:** keep stock changes in the movement ledger ([6212ab9](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/6212ab958faefe7040793c63c71077b43808be9f))
* **shared:** map database errors and bound validation/pagination ([9d23d0e](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/9d23d0e724098623445b2d3ea7d9fb4da3174e0d))
* **terraform:** keep the Redis AUTH token out of ECS variables ([2bc8877](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/2bc8877c9773bf56e1117386412aea2d90ab02e9))
* **test:** pin faker as a CommonJS dev dependency ([1699442](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/169944257a3b85449cd7485d48e0b2a7ee1a71da))


### Features

* **bootstrap:** protect OIDC identity and add per-env bootstrap backends ([d7f1b13](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/d7f1b130362230bedfb569422766720eccdb08ee))
* **canary:** probe public endpoints every 30 minutes ([5fcae66](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/5fcae661ed3e01423596b143e46ca606745ad04f))
* **ci:** validate migrations and promote through environments ([7186473](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/71864739551c3b25b9576a4789f9715aeba51828))
* **dr:** add restore runbook and drill script ([b06a7a7](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/b06a7a70730009aeee2a5c02b2c3269ef0043e00))
* **frontend:** complete accessibility, strict CSP and performance budget ([8e22efa](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/8e22efab683d24591baab2d397dd99e861794552))
* **frontend:** validate API origin and ship security headers ([33cde4c](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/33cde4ce64efa5fddc12ac4cef816ac23110592f))
* **governance:** add ownership, PR/issue templates and main ruleset ([a242c91](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/a242c9195312a131ca7088c3ace61140404da7ed))
* **infra:** enforce database, Redis and SQS encryption guards ([3f14482](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/3f144825fb7826d8d587e32d3d229c1f69b8ae2e))
* **observability:** document SLOs and extend the dashboard ([0174524](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/0174524a251ce0db2e502537e1ff473cffce797a))
* **release:** summarize the created tag and its image ([bbb812a](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/bbb812a161a84e21e83fc6af35d64a9244cf26f0))
* **runtime:** split liveness/readiness and coordinate shutdown ([18785b6](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/18785b6a9189801023607ff4a5008fef6b4768c5))
* **services:** enforce auth, audit and diagnostics at the service edge ([5fa2dc5](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/5fa2dc5a02ca9b27802dce9a7842f4035b2b8fb7))
* **shared:** add idempotency, health and lifecycle primitives ([4fdc0f3](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/4fdc0f33ac1a127507310d9a844d3c38b17651df))
* **shared:** add JWT auth, RBAC, audit log and diagnostics gates ([9ee4e02](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/9ee4e02ac4372bf1ff81c67684a819572cbad5ef))
* **stock:** make manual stock movements idempotent ([648c47b](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/648c47ba9d6833c01bd6cad176172ea07cdc8b99))
* **terraform:** add SLO alarms, budgets and cost tags ([d7ec1e8](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/d7ec1e834ca7b3dc35df3a580abe59073c1e6e81))

# [1.12.0](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/compare/v1.11.0...v1.12.0) (2026-09-22)


### Features

* **events:** add transactional SQS outbox and idempotent consumer ([f78cefc](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/f78cefcad962d01606ac5d90b12c30647c5f7681))
* harden pipeline and complete gateway delivery ([f693475](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/f6934758e7c82b7a602945d2260911d346bc662a))
* **network:** enforce private production subnets ([7390cae](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/7390caeca5db69c5e67597ca710d4d557fbee62c))
* **observability:** alert on SQS backlog and DLQ ([cfe64ec](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/cfe64ec7608f4fc3b1274cb835dae818cfc64349))
* **security:** harden production edge and encryption ([b88a940](https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/commit/b88a940520a48d04ae19d54aff6abe2bd0d5bed5))

# Changelog — ERP Pipeline

> Formato `Keep a Changelog` + `Conventional Commits`. Generado con `semantic-release` + `conventional-changelog` (`npm run changelog`).
> Tags `v*` en `git tag --list` — ver `.releaserc.json:1`.

Todos los cambios notables. `Unreleased` es `main` post-último tag.

---

## [1.11.0] — 2026-09-02 — delivery polish

### Added

- **BFF** `GET /api/v1/ordenes/:id?include=producto` aggregation via `CircuitBreaker` + `GET /api/v1/bff/ordenes/:id` gateway `services/gateway` (`services/ordenes/src/routes/ordenes.js:152`, `services/gateway/src/index.js:1`, `nginx.conf:102`, `nginx.local.conf:88`) — Fase 11.1
- **Frontend** static dashboard `frontend/{index.html,app.js,styles.css,Dockerfile}` consume `GET /api/v1/...` con `X-Cache`, `X-Request-Id`, BFF, 409 handling (`frontend/README.md:1`) — Fase 11.2 `docker compose --profile frontend up` → `http://localhost:8080` + `gateway` profile `3004`
- **Demo** `docs/demo.md:1` loom + `docs/screenshots/demo.gif` + refresh tabla screenshots (Fase 11.3)
- **Badges** `README.md:3` coverage 80% + OpenAPI 3.1 + trivy + prettier + release + demo
- **ADRs** `docs/adr/ADR-005-monorepo-shared-kernel.md:1` + `ADR-006-openapi-versioning.md:1` (Fases 2/3) + `ADR-README` index
- **Release** `.releaserc.json:1` `semantic-release` `commit-analyzer/release-notes/changelog/npm/github/git` + `CHANGELOG.md:1` + `package.json:12` `release/changelog` scripts + `.github/workflows/release.yml` + tags `v1.11.0`
- **Design FAQ** `docs/design-faq.md:1` 17 Q&A rollback, FinOps, decoupling, cache, BFF, WAF, observability (Fase 11.7)

### Changed

- `README.md:3` badges + `README.md:190` Demo section links
- `docs/ARCHITECTURE.md:42` layout frontend/gateway + roadmap 1-11 + runbooks Fase 11
- `nginx/nginx.conf:22` + `nginx.local.conf:22` upstream `gateway` + BFF location
- `docker-compose.yml:149` gateway/frontend profiles
- `package.json:12` devDeps `semantic-release` `conventional-changelog-cli`

---

## [1.10.0] — 2026-09-02 — Fase 10 scale & resilience (FinOps toggle)

### Added

- Circuit breaker `packages/shared/src/circuitBreaker.js:1` + cache Redis/memory `cache.js:1` + queue SQS `queue.js:1`
- Decoupling `ordenes → productos` HTTP `PRODUCTOS_URL` + fallback DB (`ordenes.js:23`), `GET /productos/:id`, `PUT/DELETE`, `GET /ordenes/_circuit`
- Stock TX `BEGIN; SELECT FOR UPDATE; INSERT; COMMIT` + `409 STOCK_CONFLICT` (`stock.js:42`), `POST /productos` `GET /productos` `X-Cache`
- ALB `aws_lb` + TG `ip:80 /health` + listeners 80/443 (`compute/main.tf:320`) toggle `enable_alb`
- Autoscaling `aws_appautoscaling_target 1-4` CPU 70% + memory 80% (`compute/main.tf:296`) toggle `enable_autoscaling`
- Redis `redis:7-alpine` compose + ElastiCache `cache.t3.micro` (`cache.tf:1`) toggle `enable_redis`, SQS `ordenes` + DLQ (`sqs.tf:1`) toggle `enable_sqs`
- `scripts/chaos.sh:1` + `scripts/k6/resilience.js:1` 50 rps p95<300ms

### Changed

- `terraform/variables.tf:80` toggles `enable_alb/autoscaling/redis/sqs`, `environments/*.tfvars`, `outputs.tf`, `cache.tf/sqs.tf`, `taskdef.json.tftpl` `REDIS_URL/SQS_QUEUE_URL/PRODUCTOS_URL`
- `docker-compose.yml:42` redis healthcheck + envs `REDIS_URL/CACHE_TTL/PRODUCTOS_URL`

Docs: `README.md:160` Scale, `ARCHITECTURE.md:54` módulos Fase 10, `ADR-004-scaling-strategy.md:1`

---

## [1.9.0] — 2026-09-02 — Fase 9 observabilidad

- Logs `AsyncLocalStorage` `requestId` (`logger.js:14` + `middleware.js:12`), retention `7d dev / 90d prod` (`compute/main.tf:110`)
- Metrics `prom-client` histogram + `http_requests_total` + `GET /metrics` (`metrics.js:20`, `nginx.conf:45`)
- Dashboard `dashboard.tf:10` 6 widgets + `observability.tf:49` 4 alarmas `ServiceErrorCount/p95/5xx/DBConnections`
- Tracing OTel `tracing.js:20` `OTEL_ENABLED` + `health/details` pool stats (`health.js:60`)
- Docs `docs/observability.md:1` + `runbooks/alert.md:1`

Docs: `README.md:145` Monitoring, `ARCHITECTURE.md:85` Observabilidad, roadmap 1-9

---

## [1.8.0] — 2026-09-02 — Fase 8 seguridad

- SSM `GetParameter/GetParameters + kms:Decrypt ViaService`, RDS CA bundle `certs/rds-ca-bundle.pem` `/app/certs` `rejectUnauthorized:true` prod (`db.js:18`)
- `helmet/cors/compression/rate-limit 100/min` + `trust proxy 1` (`middleware.js:20`), NGINX `limit_req_zone 30r/s burst 60 429` + headers `X-Content-Type-Options/HSTS` (`nginx.conf:36`)
- OIDC prod `refs/heads/main` strict (`cicd.tf:56`), `gitleaks/trivy` + `npm audit --omit=dev high` + `snyk` (`pipeline.yml:180`), WAF ADR-003

---

## [1.7.0] — 2026-09-01 — Fase 7 infra multi-env

- `environments/{dev,staging,prod}.tfvars + backend.hcl` per env, `enable_nat_gateway` `count` private subnets + NAT toggle, `taskdef.json.tftpl` templatefile, ECR `keep 5`, Cloud Map `erp.local` service discovery, `deploy.sh` hardened lock+digest+wait, teardown prod guard

---

## [1.6.0] — 2026-09-01 — Fase 6 CI

- `concurrency` cancel, `buildx gha cache`, `gitleaks/trivy fs`, `terraform fmt/validate/tflint/checkov`, `eslint --cache`, `dorny/paths-filter`, `jest --coverage` artifacts, `build` `cache-from/to gha`

---

## [1.5.0] — 2026-09-01 — Fase 5 datos

- `schema_migrations` + advisory lock + transactional per-file, triggers `updated_at`, stock invariant `005_stock_invariant.sql`, `pg_trgm GIN`, `rds parameter group`, backup 7d prod

---

## [1.4.0] — 2026-09-01 — Fase 4 testing

- `jest --forceExit --coverage` + `test-helpers` + `productos/ordenes/stock` CRUD + pagination + validation + contract + `e2e.sh` + `k6/smoke.js` coverage 80% threshold

---

## [1.3.0] — 2026-09-01 — Fase 3 hardening API

- OpenAPI 3.1 `docs/openapi.yaml`, `/api/v1` versioned + legacy `/api`, `zod` `validateRequest`, `stock ?? 0` fix, `helmet/cors/compression/request-id`, `AppError`, pagination `?page&limit&sort` + `Link`, health `live/ready`

---

## [1.2.0] — 2026-05-20 — Fase 2 DX & monorepo

- `docker-compose.yml` + `compose.override.yml` hot-reload + `npm workspaces` `packages/shared` `{logger,db,errors,validate}` + `Makefile` + `.dockerignore`

---

## [1.1.0] — 2026-05-20 — Fase 1 higiene

- `.editorconfig/.nvmrc/.tool-versions/.prettierrc`, `eslint import/order`, `.gitattributes`, `CODEOWNERS`, `dependabot/renovate`, `ARCHITECTURE.md`, `bootstrap-backend.sh` idempotencia

---

## [0.1.0] — 2026-03-20 — Scaffold

- VPC, RDS `db.t3.micro`, ECS sidecar nginx + 3 Node services, SSM secrets, OIDC, pipeline `lint→test→build→deploy`

---

## Unreleased

- Ver `git log --oneline` para commits post `v1.11.0`
- Release next: `npm run release` (semantic-release) o `npm run changelog` (preview)

[1.11.0]: https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/releases/tag/v1.11.0
[1.10.0]: https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/releases/tag/v1.10.0
[1.9.0]: https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/releases/tag/v1.9.0
[1.8.0]: https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/releases/tag/v1.8.0
[1.7.0]: https://github.com/Francisco-cor/Pipeline_CI-CD_IaC/releases/tag/v1.7.0
