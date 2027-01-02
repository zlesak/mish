# MISH

**MISH je webová aplikace pro výuku anatomie a podobných oborů nad 3D modely preparátů.** Vzniká pro Lékařskou
fakultu v Hradci Králové Univerzity Karlovy a Fakultu informatiky a managementu Univerzity Hradec Králové.

Učitel nahraje 3D model s texturami a **pojmenovanými oblastmi**, napíše **kapitoly**, jejichž text odkazuje na oblasti
modelu, připraví **kvízy** (i otázky „označte na modelu“) a poskládá z kapitol **kurzy** pro své skupiny. Student
čte, prohlíží si model, vyplňuje kvízy a vidí, kde ve studiu je.

Tento repozitář je nový systém v JS/TS. Starý systém v Javě a Vaadinu ([zlesak/mishappfrontend](https://github.com/zlesak/mishappfrontend))
nikdy neběžel v produkci, takže se **nic nemigruje** a nový systém začíná s prázdnou databází (rozhodnutí D8,
[`docs/data-migration.md`](docs/data-migration.md)). Převzala se jen doménová logika, zapsaná jako
[katalog pravidel](docs/domain-rules.md).

<p align="center">
  <img src="apps/api/guides/img/dashboard-teacher.webp" width="820"
    alt="Přehled učitelky: rozpracované koncepty, nově odevzdané kvízy s průměrem a nejhorší otázkou, upozornění na rozbitý odkaz na oblast modelu a její kurzy">
</p>

## Role

Role čte MISH z tokenu Keycloaku; jediný zdroj pravdy o tom, kdo co smí, je
[matice oprávnění](docs/security/permissions.yaml) ([vykreslená tabulka](docs/security/README.md)).

| Role | Kdo ji má | Co dělá |
| --- | --- | --- |
| `student` | každý přihlášený (výchozí role realmu) | čte zpřístupněné kapitoly a kurzy, prohlíží modely, vyplňuje kvízy, vidí své studium |
| `teacher` | členové skupiny Keycloaku `MISH-ucitele` | tvoří modely, kapitoly, kvízy, kurzy a skupiny, zpřístupňuje je, vidí výsledky a analytiku |
| `admin` | členové skupiny `MISH-spravci` | spravuje cizí obsah a skupiny, export dat; učitelské akce sám nedává (D2) |
| `anonymous` | kdo není přihlášený (není to role Keycloaku) | vidí úvodní stránku a veřejné návody, žádnou akci z matice |

## Co umí

### Modely

Nahrání modelu (OBJ nebo GLB) s texturami a CSV oblastí, které hlídá přísný parser (`@mish/model-files`), kontrola
souborů antivirem (clamd), orientace modelu, publikování a náhled dopadů změny na kapitoly a kvízy. Prohlížeč
(`@mish/3d-viewer`, Three.js) má výběr textury a oblasti s hledáním, ovládání kamery z klávesnice, celou obrazovku,
průhledné zobrazení textury oblastí přes hlavní texturu a náhradní zobrazení bez WebGL.

### Kapitoly

Editor (Tiptap) s průběžnou kontrolou odkazů na oblasti, historie verzí s obnovou, obrázky, import z Moodle (ZIP),
náhled pro studenty a zpřístupnění kapitoly studentům, skupinám nebo všem přihlášeným. Na kapitole můžou
spolupracovat další učitelé a vlastník ji může předat ([ADR 0010](docs/adr/0010-spoluprace-na-kapitolach.md)).
Student čte kapitolu s obsahem a průběhem čtení; klik na odkaz v textu ukáže oblast na modelu.

| Model s vybranou oblastí | Kapitola s modelem |
| --- | --- |
| <img src="apps/api/guides/img/model-view-area.webp" width="400" alt="Detail modelu stehenní kosti: vybraná textura a oblast caput femoris zvýrazněná zeleně, ovládání prohlížeče"> | <img src="apps/api/guides/img/chapter-view-area.webp" width="400" alt="Čtení kapitoly: vložený model stehenní kosti s vybranou oblastí caput femoris"> |

<p align="center">
  <img src="apps/api/guides/img/chapter-edit-editor.webp" width="820"
    alt="Editor kapitoly: průběžná kontrola odkazů na oblasti, historie verzí, import z Moodle, náhled pro studenty a nástrojová lišta editoru">
</p>

### Kvízy

Editor kvízů se šesti typy otázek (jedna a více správných odpovědí, otevřená odpověď, přiřazování, řazení a označení
oblasti na modelu), kvízy na čas, uložení odpovědí i při výpadku sítě, výsledky a statistiky otázek pro učitele.
Hodnotí se jen na serveru a student klíč nikdy nedostane (`@mish/quiz-core`).

### Kurzy a skupiny

Kurz seskupuje kapitoly a ukazuje studentovi, kde skončil. Učitel kurz sestaví, sdílí se spoluvlastníky a zpřístupní
skupinám; student se do skupiny přidá kódem.

| Otázka „označte na modelu“ | Stránka kurzu |
| --- | --- |
| <img src="apps/api/guides/img/quiz-view-texture.webp" width="400" alt="Otázka kvízu označení na modelu: odpočet času, navigace mezi otázkami, barevné oblasti a výběr oblasti písmenem bez myši"> | <img src="apps/api/guides/img/course-view-page.webp" width="400" alt="Stránka kurzu pro studentku: popis kurzu, tlačítko Pokračovat a seznam kapitol s průběhem čtení"> |

### Přehled

Úvodní stránka po přihlášení, zvlášť pro učitele (koncepty, nově odevzdané kvízy, co vyžaduje pozornost, kurzy) a pro
studenty (pokračovat ve čtení, kurzy, kvízy k vyplnění, poslední výsledky).

### Analytika učení

Pro učitele dosah kapitol, kvalita otázek vlastních kvízů (z výsledků kvízů), problémové oblasti modelu a mapa výběrů
studentů na textuře; nikdy ne aktivita jednotlivého studenta. Mapa výběrů a dosah se ukážou jen při aspoň pěti
studentech, počty v mapě výběrů jsou jen v pásmech; přesná pravidla jsou v [`docs/analytics.md`](docs/analytics.md). Pro studenty
„Moje studium“ s možností námitky, pro správce export (xAPI). Běží v MongoDB a příznaky funkcí ji drží vypnutou, dokud
sběr neschválí pověřenec pro ochranu osobních údajů ([ADR 0008](docs/adr/0008-analytika-uceni.md),
[runbook](docs/runbooks/analytics.md)).

### Nápověda a prohlídka

Návody podle role přímo v aplikaci (servíruje je API z [`apps/api/guides`](apps/api/guides), veřejné jsou v
`apps/shell/public/docs`) a prohlídka aplikace, která novému uživateli ukáže navigaci a hlavní části podle jeho rolí.

| Mapa výběrů studentů | Prohlídka aplikace |
| --- | --- |
| <img src="apps/api/guides/img/learning-analytics-heatmap.webp" width="400" alt="Analytika učení: mapa výběrů studentů na textuře v mřížce, počty studentů jen v pásmech, tabulka buněk s oblastmi"> | <img src="apps/api/guides/img/dashboard-tour.webp" width="400" alt="Přehled studentky s prohlídkou aplikace: krok 2 z 8 popisuje hlavní navigaci"> |

### Napříč aplikací

Fulltextové hledání v kapitolách, čeština a angličtina (a pseudo-locale pro kontrolu překladů), světlý a tmavý režim,
přístupnost podle WCAG (axe ve Storybooku i v e2e), příznaky funkcí (OpenFeature), měření výkonu z prohlížeče bez
osobních údajů a průběh dlouhých operací přes SSE.

## Architektura

Ve v1 je backend **modulární monolit v NestJS** a frontend **mikrofrontendy** (React, Module Federation), které se
stavějí a vydávají společně jednou verzí. Vše běží na jednom VM v `docker compose`.

```mermaid
flowchart LR
  B[Prohlížeč] -->|HTTPS| N[nginx<br/>TLS, statický frontend]
  N -.->|/ statické soubory| W[(vydání frontendu<br/>shell + remoty)]
  N -->|/api| A[app: NestJS<br/>modulární monolit]
  N -->|/auth| K[Keycloak 26]
  K --> P[(PostgreSQL)]
  A --> M[(MongoDB<br/>replica set, outbox)]
  A --> C[clamd]
```

- **`apps/api`**: moduly `models`, `chapters`, `quizzes`, `assessment`, `courses` (i skupiny), `summary`, `analytics`,
  `search`, `docs`, `users`, `flags`, `rum`, `operations` a `ping`. Mezi sebou mluví jen přes svůj `index.ts` (AR-03),
  události jdou přes outbox v MongoDB. Podrobnosti v [`apps/api/README.md`](apps/api/README.md).
- **`apps/shell`** je hostitel Module Federation (Rsbuild, React, přihlášení OIDC PKCE), remoty jsou `apps/models`,
  `apps/chapters` (kapitoly a skupiny), `apps/quizzes` a `apps/courses`.
- **`packages/`**: 15 sdílených balíčků (UI, tokeny, i18n, auth, 3D prohlížeč, jádro kvízů, …), popsané v
  [`packages/README.md`](packages/README.md). Klient API `@mish/api-client` se generuje z OpenAPI kontraktů v
  [`docs/api`](docs/api/README.md).
- **Další složky:** `infra/` (compose, Keycloak, nginx, zálohy, nasazení), `e2e/` (Playwright a BDD), `perf/` (k6),
  `scripts/` (seed, snímky návodů), `tools/` (sdílená konfigurace MF a kontroly CI).

Proč je to takhle: [ADR 0001 – Stack a architektura v1](docs/adr/0001-stack-v1.md) a
[ADR 0002 – Hosting v1](docs/adr/0002-hosting.md); kdy se přejde na samostatně vydávané remoty a služby, říkají
spouštěče v ADR 0001.

## Rychlý start

Potřebujete Node 24 (`.nvmrc`) a pnpm ve verzi z `package.json` (přes corepack); pro celý stack Docker.

```sh
nvm use && corepack enable && pnpm install
pnpm check                    # lint, typecheck, testy a build (Turborepo)
pnpm format:check
```

**Vývoj frontendu.** Shell běží na portu 3000 (pevně, realm Keycloaku počítá s `http://localhost:3000/*`) a
požadavky na `/api` přeposílá na API na portu 3100, stejně jako nginx. API ke startu potřebuje proměnné `MONGO_URL` a
`OIDC_ISSUER` (bez výchozích hodnot, `packages/service-kit/src/config/config.ts`) a běžící MongoDB (replica set) a
Keycloak; žádný runbook zatím nepopisuje, jak je napojit na lokální stack. Na vyzkoušení celé aplikace je proto
jednodušší stack níže.

```sh
pnpm turbo run build --filter=@mish/api    # i s balíčky, na kterých API stojí
MONGO_URL=… OIDC_ISSUER=… pnpm --filter @mish/api start   # http://localhost:3100/api/health
pnpm --filter @mish/shell dev                            # http://localhost:3000, jen shell bez remotů
```

**Celý stack se seed daty.** Potřebuje Docker (na Macu např. Colima). Postaví image z commitnutého stromu, nasadí je na
<https://localhost:9543> (self-signed certifikát, prohlížeč ho jednou odsouhlasí) a naplní ukázkovými daty: 3 syntetické
modely, kapitoly, kvízy a skupina, učitelka `alice` a student `bart` z testovacího realmu. Zdrojem pravdy je
[`docs/runbooks/deploy.md`](docs/runbooks/deploy.md) (oddíl První spuštění).

```sh
cp infra/staging.env.example infra/staging.env                 # jen poprvé
infra/deploy/ensure-keys.sh                                    # jen poprvé: vygeneruje ANALYTICS_LEARNER_KEY
infra/deploy/build-images.sh                                   # vypíše verzi; za TLS proxy s EXTRA_CA_FILE=/cesta/ca.pem
SEED=1 infra/deploy/deploy.sh <verze>                          # nasadí a naplní
NODE_EXTRA_CA_CERTS=infra/.deploy/ca.pem node scripts/seed/seed.ts --base-url https://localhost:9543    # seed znovu, kdykoli (idempotentní)
```

**Docs dataset.** Ukázková třída studentů nad skutečným modelem stehenní kosti, ze které jsou snímky návodů i v tomto
README. Staví se jen na vyhrazeném slotu `mishv1-e2e2` (port 9443, neběží souběžně s vývojovým stackem `mishv1`, který
používá stejný port). Model se bere ze složky, kterou určuje proměnná `MISH_DOCS_ASSETS`; ta složka v repozitáři
**není a nesmí být**. Postup: [`docs/runbooks/guide-screenshots.md`](docs/runbooks/guide-screenshots.md).

Další postupy a porty: [lokální stack](docs/runbooks/local-stack.md), [nasazení a seed](docs/runbooks/deploy.md),
[e2e](docs/runbooks/e2e.md), [`scripts/seed`](scripts/seed/README.md).

## Kam dál

- [`docs/README.md`](docs/README.md): rozcestník celé dokumentace.
- Nový v projektu: [úvod pro vývojáře](docs/developer-start.md), [provoz](docs/runbooks/README.md),
  [předání projektu](docs/handover.md).
- [Runbooky](docs/runbooks): [lokální stack](docs/runbooks/local-stack.md), [nasazení](docs/runbooks/deploy.md),
  [e2e](docs/runbooks/e2e.md), [CI](docs/runbooks/ci.md), [záloha a obnova](docs/runbooks/backup-restore.md),
  [analytika učení](docs/runbooks/analytics.md), [snímky návodů](docs/runbooks/guide-screenshots.md).
- [ADR 0001–0010](docs/adr/README.md): architektonická rozhodnutí a proč, včetně rozhodnutí M0 (D1–D8).
- [Bezpečnost](docs/security/README.md), [kontrakty API](docs/api/README.md), [nefunkční požadavky](docs/nfr.md),
  [vývojové zásady](docs/development-guidelines.md), [slovník pojmů](docs/glossary.md) a [texty a překlady](docs/i18n.md).
- [`docs/history/`](docs/history/README.md): záznamy o uzavření milníků (co se ověřilo a jak).
- [`CONTRIBUTING.md`](CONTRIBUTING.md): postup, formát commitů, PR a pravidla testů; CI popisuje
  [`docs/runbooks/ci.md`](docs/runbooks/ci.md).
- [`packages/README.md`](packages/README.md): sdílené balíčky a jejich konvence.

## Autoři a licence

MIT, viz [`LICENSE`](LICENSE).

**Logo MISH** (myška s fonendoskopem, `apps/shell/public/icons/`, `favicon.ico`, `apple-touch-icon.png`): ilustraci
vygenerovala umělá inteligence (potvrdil autor projektu 2. 12. 2026, #254); originál je `MISH_icon.ico` (256 × 256)
ze starého systému. Má ji právo používat autor projektu a je součástí repozitáře pod licencí MIT; velikosti 192 a 512 px
jsou zvětšením originálu. Případná změna loga je jen výměna těchto souborů.

**Loga fakult** na úvodní stránce (`apps/shell/public/img`, viz [`IMAGES.md`](apps/shell/src/landing/IMAGES.md)) se
nesmí upravovat; oprávnění k užití podle manuálů vizuálního stylu obou fakult se ověřuje v #107.
