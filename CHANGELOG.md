# Changelog

## [0.1.1](https://github.com/zlesak/mish/compare/v0.1.0...v0.1.1) (2026-11-30)


### Features

* **3d-viewer:** add @mish/3d-viewer, the Three.js scene as a React component ([#147](https://github.com/zlesak/mish/issues/147)) ([b31e455](https://github.com/zlesak/mish/commit/b31e455fda25fc22306f553f7f5570933f2977f0))
* **3d-viewer:** add quiz mode with letter-only areas, correct-area outline and attempt adapter ([#187](https://github.com/zlesak/mish/issues/187)) ([7153dfb](https://github.com/zlesak/mish/commit/7153dfb99084282bf1729be7b9d802ad2e2bae58))
* **3d-viewer:** show real models – Meshopt GLB, ModelDetail adapter, area links and unavailable state ([#164](https://github.com/zlesak/mish/issues/164)) ([a554b1b](https://github.com/zlesak/mish/commit/a554b1b456c789bf3d3b4814b63eb5baa55a9d2f))
* **api:** add the assessment module with server-timed attempts, saves, submission and results ([#191](https://github.com/zlesak/mish/issues/191)) ([4ef2a2e](https://github.com/zlesak/mish/commit/4ef2a2e0d8cad79e597c65badef56243192d3fa1))
* **api:** add the quizzes module with the answer key kept server-side and quiz usage of models ([#188](https://github.com/zlesak/mish/issues/188)) ([680ee09](https://github.com/zlesak/mish/commit/680ee09617b8ad437d6461dcae38e19beb5fe1e8))
* **api:** add the search and users modules and wire them into chapters and models ([#170](https://github.com/zlesak/mish/issues/170)) ([5d90b3f](https://github.com/zlesak/mish/commit/5d90b3fc5786e738dcfd8c7ba98520bff32d4350))
* **api:** define the M2 content contracts, permission matrix, events and ADR 0005 ([#161](https://github.com/zlesak/mish/issues/161)) ([01da690](https://github.com/zlesak/mish/commit/01da69096c7cd8a8e8a7db82d292fd6cb83d2c39))
* **api:** define the M3 quiz and assessment contracts, permission matrix, events and ADR 0006 ([#184](https://github.com/zlesak/mish/issues/184)) ([2cbc99a](https://github.com/zlesak/mish/commit/2cbc99a0adb1ea4cd0fb5a7d0667a4003b8b36e6))
* **auth:** add @mish/auth and @mish/api-client and wire sign-in into the shell ([#151](https://github.com/zlesak/mish/issues/151)) ([9f599cb](https://github.com/zlesak/mish/commit/9f599cb2a4a5adc9aa9ecc76bd55debbcf54601b))
* **chapters:** add the chapter editor on Tiptap with models, checks and preview ([#178](https://github.com/zlesak/mish/issues/178)) ([e5d00dc](https://github.com/zlesak/mish/commit/e5d00dcf7a6bf566a15beb00de37836d91c334e6))
* **chapters:** add the chapters listing and reader with subchapters, search and models ([#173](https://github.com/zlesak/mish/issues/173)) ([3fcc722](https://github.com/zlesak/mish/commit/3fcc72284a67bc4852d29a1334fb5c80a727c0f6))
* **chapters:** add the chapters module with access by grants, versions, events and 16 MiB writes ([#169](https://github.com/zlesak/mish/issues/169)) ([c5029f4](https://github.com/zlesak/mish/commit/c5029f4470f883c3da3a5e33ba18d71a0024860f))
* **chapters:** add the Moodle import dialog with model choice, progress and summary ([#179](https://github.com/zlesak/mish/issues/179)) ([c822563](https://github.com/zlesak/mish/commit/c8225638d121139426263693824052ae0d549513)), closes [#25](https://github.com/zlesak/mish/issues/25)
* **chapters:** icon toolbar for the chapter editor with Vložit and overflow menus ([#201](https://github.com/zlesak/mish/issues/201)) ([68f00ca](https://github.com/zlesak/mish/commit/68f00ca84e1e59ec5ceb036b447087690859352a))
* **chapters:** import a Moodle book into a draft chapter with bounded archive handling ([#174](https://github.com/zlesak/mish/issues/174)) ([cf13eeb](https://github.com/zlesak/mish/commit/cf13eebbd56ee8c777cadb474fa2fb4787b37e7b))
* **content:** add @mish/content with one inline-HTML whitelist, schema, outline, check and reader ([#162](https://github.com/zlesak/mish/issues/162)) ([b0c2c7a](https://github.com/zlesak/mish/commit/b0c2c7af96056d099538d8e5672f9af9fd16b9db))
* **docs,models:** serve role guides through the API and check area colours against the texture ([#181](https://github.com/zlesak/mish/issues/181)) ([eacec09](https://github.com/zlesak/mish/commit/eacec09653fd08704d70ccc8d5705ccd48ad58c4)), closes [#43](https://github.com/zlesak/mish/issues/43)
* **docs:** write the M2 guides with new screenshots and add the M2 exit feature ([#182](https://github.com/zlesak/mish/issues/182)) ([d6a1ea1](https://github.com/zlesak/mish/commit/d6a1ea14f29c76ef1c0977448a474d57c8b00cc6)), closes [#60](https://github.com/zlesak/mish/issues/60)
* **flags:** add OpenFeature feature flags and the RUM intake ([#150](https://github.com/zlesak/mish/issues/150)) ([c8a5035](https://github.com/zlesak/mish/commit/c8a5035e21f92fb5c7cb70d35496d7df468f8c59))
* **i18n:** add @mish/i18n text catalog, Intl formats and check:i18n ([dc53f71](https://github.com/zlesak/mish/commit/dc53f71849aa0db6cf3c60e24bb75c02fafd7ff1))
* **infra:** add encrypted backups with a restore test, unprivileged nginx and a trivy gate ([#154](https://github.com/zlesak/mish/issues/154)) ([b43268c](https://github.com/zlesak/mish/commit/b43268c4c9b73427b0fb6a648c169979a02c2f3b))
* **infra:** add release images, local staging-like deploy and one-command rollback ([#152](https://github.com/zlesak/mish/issues/152)) ([d1f210d](https://github.com/zlesak/mish/commit/d1f210d4a79e2fd5d7dd6f8f0fe71f9f52b26832))
* **infra:** add the v1 infrastructure stack as one compose file ([1605439](https://github.com/zlesak/mish/commit/16054396cff2fea02f25ad9f51b4c13556b23337))
* **models:** add the models module with checked uploads, usage projection and safe delete ([#167](https://github.com/zlesak/mish/issues/167)) ([e4dc3e6](https://github.com/zlesak/mish/commit/e4dc3e6c23b5d64d11a333e5da9799703f718c83))
* **models:** add the models remote with listing, detail, checked uploads and publishing ([#171](https://github.com/zlesak/mish/issues/171)) ([bf7a6d1](https://github.com/zlesak/mish/commit/bf7a6d1b0865dfb77d047876a6a4a01d3280891b))
* **models:** convert uploaded models to GLB with Meshopt in a worker thread ([#172](https://github.com/zlesak/mish/issues/172)) ([86bbfdc](https://github.com/zlesak/mish/commit/86bbfdc223c217576279ba4d2da8dfc90effb65a)), closes [#140](https://github.com/zlesak/mish/issues/140)
* **quiz-core:** add validation, grading and the student attempt shape for quizzes ([#185](https://github.com/zlesak/mish/issues/185)) ([4be164f](https://github.com/zlesak/mish/commit/4be164ffeac66f0d4bcae05b6bbb16cb6533d72c))
* **quizzes:** add the quizzes listing, detail, publishing, owner change and seed:quiz ([#202](https://github.com/zlesak/mish/issues/202)) ([5d56ed4](https://github.com/zlesak/mish/commit/5d56ed444d1c9a6389daa2ccf5b574483eb6ae3c))
* **quizzes:** add the quizzes remote skeleton with routes, menus and i18n namespaces ([#189](https://github.com/zlesak/mish/issues/189)) ([1a4f3d5](https://github.com/zlesak/mish/commit/1a4f3d559fe515478f2d3240f1121d1965088ec8))
* **service-kit:** add JWT auth, permission matrix, problems, ECS logs and audit ([#145](https://github.com/zlesak/mish/issues/145)) ([89082f4](https://github.com/zlesak/mish/commit/89082f468c8e4657f910bbda49059959fcfe9882))
* **service-kit:** add outbox, job queue, operations, SSE and idempotency ([#149](https://github.com/zlesak/mish/issues/149)) ([8c27dc9](https://github.com/zlesak/mish/commit/8c27dc9a77dad6a14b0fd7a322731b129975a22e))
* **shell:** add the documentation route, administration redirect and owner change UI ([#177](https://github.com/zlesak/mish/issues/177)) ([5106a02](https://github.com/zlesak/mish/commit/5106a02a335d7860eb88753ec9940e64633883da))
* **shell:** add the Module Federation shell, chapters remote and MF checks ([#148](https://github.com/zlesak/mish/issues/148)) ([2bd33ca](https://github.com/zlesak/mish/commit/2bd33ca5cb7e18c4efdd92f234d8dd6f4503713f))
* **shell:** add the shell screens and wire feature flags and RUM ([#158](https://github.com/zlesak/mish/issues/158)) ([164f387](https://github.com/zlesak/mish/commit/164f38736af88306396b32cc81126d96e48d1971))
* **ui:** add @mish/ui design system and @mish/tokens ([#146](https://github.com/zlesak/mish/issues/146)) ([0768415](https://github.com/zlesak/mish/commit/076841504bec9412984fcb721f1e229a736945e5))
* **ui:** add filter bar, upload and check components for the content slices ([#163](https://github.com/zlesak/mish/issues/163)) ([ae04186](https://github.com/zlesak/mish/commit/ae04186e7a492fa8340e5d93788e27e1f6ac589b))


### Bug Fixes

* **3d-viewer:** build the area-highlight worker without the federation runtime ([#175](https://github.com/zlesak/mish/issues/175)) ([0598a8c](https://github.com/zlesak/mish/commit/0598a8c5b5c022955282cfced19d433e1dc03969))
* **3d-viewer:** report loading until the active model is on screen ([#165](https://github.com/zlesak/mish/issues/165)) ([f173786](https://github.com/zlesak/mish/commit/f1737862733e03399d6a6ebf386e3b72296720e3))
* close the M2 follow-ups (creatorName sort, conversion warning, import retries, seeder) ([#183](https://github.com/zlesak/mish/issues/183)) ([57b6fdd](https://github.com/zlesak/mish/commit/57b6fdd53ef5fcfc3a12ce9de5567606aed5dd52))
