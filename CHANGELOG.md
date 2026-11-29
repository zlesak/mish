# Changelog

## [0.1.1](https://github.com/zlesak/mish/compare/v0.1.0...v0.1.1) (2026-11-29)


### Features

* **3d-viewer:** add @mish/3d-viewer, the Three.js scene as a React component ([#147](https://github.com/zlesak/mish/issues/147)) ([b31e455](https://github.com/zlesak/mish/commit/b31e455fda25fc22306f553f7f5570933f2977f0))
* **3d-viewer:** show real models – Meshopt GLB, ModelDetail adapter, area links and unavailable state ([#164](https://github.com/zlesak/mish/issues/164)) ([a554b1b](https://github.com/zlesak/mish/commit/a554b1b456c789bf3d3b4814b63eb5baa55a9d2f))
* **api:** define the M2 content contracts, permission matrix, events and ADR 0005 ([#161](https://github.com/zlesak/mish/issues/161)) ([01da690](https://github.com/zlesak/mish/commit/01da69096c7cd8a8e8a7db82d292fd6cb83d2c39))
* **auth:** add @mish/auth and @mish/api-client and wire sign-in into the shell ([#151](https://github.com/zlesak/mish/issues/151)) ([9f599cb](https://github.com/zlesak/mish/commit/9f599cb2a4a5adc9aa9ecc76bd55debbcf54601b))
* **content:** add @mish/content with one inline-HTML whitelist, schema, outline, check and reader ([#162](https://github.com/zlesak/mish/issues/162)) ([b0c2c7a](https://github.com/zlesak/mish/commit/b0c2c7af96056d099538d8e5672f9af9fd16b9db))
* **flags:** add OpenFeature feature flags and the RUM intake ([#150](https://github.com/zlesak/mish/issues/150)) ([c8a5035](https://github.com/zlesak/mish/commit/c8a5035e21f92fb5c7cb70d35496d7df468f8c59))
* **i18n:** add @mish/i18n text catalog, Intl formats and check:i18n ([dc53f71](https://github.com/zlesak/mish/commit/dc53f71849aa0db6cf3c60e24bb75c02fafd7ff1))
* **infra:** add encrypted backups with a restore test, unprivileged nginx and a trivy gate ([#154](https://github.com/zlesak/mish/issues/154)) ([b43268c](https://github.com/zlesak/mish/commit/b43268c4c9b73427b0fb6a648c169979a02c2f3b))
* **infra:** add release images, local staging-like deploy and one-command rollback ([#152](https://github.com/zlesak/mish/issues/152)) ([d1f210d](https://github.com/zlesak/mish/commit/d1f210d4a79e2fd5d7dd6f8f0fe71f9f52b26832))
* **infra:** add the v1 infrastructure stack as one compose file ([1605439](https://github.com/zlesak/mish/commit/16054396cff2fea02f25ad9f51b4c13556b23337))
* **models:** add the models module with checked uploads, usage projection and safe delete ([#167](https://github.com/zlesak/mish/issues/167)) ([e4dc3e6](https://github.com/zlesak/mish/commit/e4dc3e6c23b5d64d11a333e5da9799703f718c83))
* **service-kit:** add JWT auth, permission matrix, problems, ECS logs and audit ([#145](https://github.com/zlesak/mish/issues/145)) ([89082f4](https://github.com/zlesak/mish/commit/89082f468c8e4657f910bbda49059959fcfe9882))
* **service-kit:** add outbox, job queue, operations, SSE and idempotency ([#149](https://github.com/zlesak/mish/issues/149)) ([8c27dc9](https://github.com/zlesak/mish/commit/8c27dc9a77dad6a14b0fd7a322731b129975a22e))
* **shell:** add the Module Federation shell, chapters remote and MF checks ([#148](https://github.com/zlesak/mish/issues/148)) ([2bd33ca](https://github.com/zlesak/mish/commit/2bd33ca5cb7e18c4efdd92f234d8dd6f4503713f))
* **shell:** add the shell screens and wire feature flags and RUM ([#158](https://github.com/zlesak/mish/issues/158)) ([164f387](https://github.com/zlesak/mish/commit/164f38736af88306396b32cc81126d96e48d1971))
* **ui:** add @mish/ui design system and @mish/tokens ([#146](https://github.com/zlesak/mish/issues/146)) ([0768415](https://github.com/zlesak/mish/commit/076841504bec9412984fcb721f1e229a736945e5))
* **ui:** add filter bar, upload and check components for the content slices ([#163](https://github.com/zlesak/mish/issues/163)) ([ae04186](https://github.com/zlesak/mish/commit/ae04186e7a492fa8340e5d93788e27e1f6ac589b))


### Bug Fixes

* **3d-viewer:** report loading until the active model is on screen ([#165](https://github.com/zlesak/mish/issues/165)) ([f173786](https://github.com/zlesak/mish/commit/f1737862733e03399d6a6ebf386e3b72296720e3))
