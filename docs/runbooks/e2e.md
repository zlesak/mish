# E2E sada (W14, #15)

Jediná e2e sada je ve složce `e2e/` (balíček `@mish/e2e`). Dřívější `apps/shell/e2e` (W8, W10) a `apps/shell/e2e-staging`
(W11) jsou do ní přesunuté, takže nové testy patří do `e2e/specs/` (Playwright) nebo `e2e/features/` (Gherkin česky,
TS-02). Sada běží proti **compose stacku** s vydáním nasazeným stejným `infra/deploy/deploy.sh` jako staging-like
stack (W11). Bez stacku běží proti lokálnímu statickému serveru vydání s produkční CSP; testy se značkou `@stack`
(přihlášení, hlavičky nginx, API) se pak přeskočí.

## Co sada hlídá

| Soubor | Co | Prohlížeče |
|---|---|---|
| `features/modely.feature`, `specs/models-*.spec.ts` | modely (M2-7): nahrání OBJ+JPG+CSV a publikování, student vybere oblast, koncept student nevidí, cizí model (server 403), EICAR zablokován s auditem, vypršení přihlášení při nahrávání, konflikty souborů, filtry v URL, smazání s výčtem kapitol, LCP výpisu učitelky | feature, EICAR, přihlášení a konflikty všechny tři; ostatní Chromium |
| `features/prihlaseni.feature` | přihlášení a role (alice učitel, bart student), 403, obnovení relace po reloadu, odhlášení, chybné jméno nebo heslo = chyba přihlášení (ne timeout; zkouší se na neexistujícím jménu, aby Keycloak nezamkl alici ani barta), tokeny mimo Web Storage | všechny tři |
| `specs/sweep.spec.ts` | **všechny routy ze seznamů aplikací** (`apps/shell/src/paths.ts` + `apps/<remote>/src/routes.ts`, sestavené v `e2e/lib/route-list.ts`) pro anonyma, alici a barta; odkazy stránek a menu účtu jako doplněk. Selže, když routa ze seznamu nebyla navštívená, nebo když odkaz vede na routu, kterou žádný seznam nezná. Na každé stránce: jeden `h1`, titulek „`h1` – MISH“ unikátní (kromě sdílených stránek 404 a 403), axe 0 serious/critical, 0 porušení CSP, scéna vykreslená **s texturou**. Bezpečnostní hlavičky všech odpovědí aplikace (CSP, `frame-ancestors 'none'` kromě `/auth-callback.*`, XFO, HSTS, nosniff, Referrer-Policy, Permissions-Policy) | Chromium |
| `specs/perf.spec.ts` | LCP < 2,5 s a CLS ≤ 0,1 (p75 ze 4 studených načtení) na každé routě, referenční síť 10 Mbit/s a 40 ms RTT ([nfr.md](../nfr.md)) | Chromium (projekt `perf`, běží sám po ostatních) |
| `specs/scene.spec.ts` | `three` a prohlížeč scény stažené jednou i při přechodu mezi scénami obou remotů (MF-01 v síťovém logu); scéna v každém prohlížeči (bez WebGL 2 náhradní hláška) | Chromium; scéna všechny tři |
| `specs/budgets.spec.ts` | rozpočty MF-05 po routách (z map chunků vydání) | Chromium |
| `specs/shell.spec.ts`, `navigation.spec.ts` | navigace, MF-06, líné menu, toasty, písma, CSP hashe React Aria, 404 | Chromium; navigace, MF-06, menu všechny tři |
| `specs/release-stack.spec.ts` | M1 exit (W11): vydání = commit z `/api/health`, `/api/ping`, PKCE přihlášení alice/bart a token přijatý API | Chromium, jen `@stack` |
| `perf/smoke.js` | k6 smoke (3 VU, 30 s): shell, `remoteEntry`, `/api/health`, discovery Keycloaku; prahy jen „vše prošlo“ | – |

**Seed dat pro routy s id ze serveru (M2-7):** routa, jejíž parametr je id vytvořené serverem (`/models/:modelId`),
má v `routes.ts` příklad `seed:<druh>` (dnes `seed:model`). Projekt `warm-up-<prohlížeč>` na stacku v **jednom**
sériovém kroku vytvoří přes API (`e2e/lib/seeding.ts`, token klienta `mish-e2e` z testovacího realmu) jednu položku
každého druhu – dnes publikovaný model alice z `e2e/fixtures/models` – a zapíše ji atomicky (dočasný soubor + rename)
do vlastního souboru `e2e/.auth/seed-<druh>.json`; `e2e/lib/route-list.ts` z nich příklad doplní (`e2e/lib/seed.ts`).
Seed je v rámci běhu idempotentní (zapsané id, které `GET` vrátí jako seed, se použije znovu) a selhání vytvoření
nebo publikování shodí warm-up, takže na stacku se nikdy nepoužije náhradní id. Bez stacku (lokální server vydání)
dostane routa náhradní id, které navštíví jen nepřihlášený návštěvník (stránka modelů mu ukáže výzvu k přihlášení bez
dotazu na API). Nový druh (kapitola v M2-8) je další položka `seeders` v `seeding.ts` za modelem, žádný zámek není
potřeba. **M2-14 tohle nahradí úplnými seed daty stacku.**

**Rozpočet nahrávání (M2-7):** nginx pouští na `/api/models/uploads` 30 požadavků/min s burstem **40** z jedné adresy
(`infra/nginx/templates/default.conf.template`, zóna `upload`). Sada `@models` nahraje za běh kolem 40 souborů (seed
přes API, BDD, EICAR, konflikty, 8 souborů, vypršení přihlášení), tedy na hraně burstu: jeden běh na čerstvém stacku
projde, opakovaný běh na stejném stacku do ~80 s může dostat 429. Formulář 429 a 503 sám zopakuje s odstupem
(2, 5, 10 s) a pak nabídne „Zkusit znovu“; při ladění mezi běhy chvíli počkejte.

**Nová stránka nebo routa** se zapisuje do seznamu své aplikace (`paths.ts` shellu, `routes.ts` remotu, parametr
s `example`) a aplikace ji z něj vykresluje; sweep ji pak navštíví sám. Routu, kterou sweep otevírat nemá (dnes
jen `/prihlaseni`, která hned přesměruje do Keycloaku), uvádí `notSwept` v `e2e/lib/route-list.ts` s důvodem.
Nový remote musí být i v `remoteRoutes` tamtéž.

Značky po řezech: `@auth`, `@shell`, `@models`, `@chapters`, `@platform`, `@a11y`, `@perf`; `@stack` = potřebuje stack,
`@cross-browser` = běží i ve Firefoxu a WebKitu. Výběr: `pnpm exec playwright test -g @models`.

## Spuštění proti stacku (jako v CI)

```bash
infra/deploy/build-images.sh                 # čistý strom; za proxy EXTRA_CA_FILE=…, viz deploy.md
e2e/scripts/stack.sh up <verze>              # compose config -q, deploy.sh (+ verify.sh), vybalí vydání do release/<verze>
cd e2e && pnpm exec bddgen
BASE_URL=https://localhost:9543 RELEASE_DIR=release/<verze> \
  pnpm exec playwright test --project=chromium --project=chromium-bdd --project=perf
e2e/scripts/stack.sh down                    # vždy; smaže i svazky
```

Stack má vlastní projekt `mishv1-e2e` a stav v `e2e/.stack/`, takže se svazky staging-like stacku nemíchá. Porty:
testovací realm přijímá přesměrování klienta `mish-spa` jen na 9543 (staging-like) a 9443 (vývojový stack); když je
9543 obsazený, `E2E_PORT=9443 e2e/scripts/stack.sh up <verze>` a `BASE_URL=https://localhost:9443`.

Bez stacku: `pnpm build:release`, potom `cd e2e && pnpm e2e` (server vydání nastartuje Playwright sám).

## Poznámky k prostředí

- Chromium je plné (`channel: 'chromium'`), ne headless shell: WebGL přes SwiftShader na Linuxu.
- Headless Firefox na Linuxu bez GPU WebGL 2 nemá (ani s `webgl.force-enabled`); test scény to očekává podle enginu
  (Firefox: náhradní hláška prohlížeče, Chromium a WebKit: model s texturou), takže ztráta WebGL 2 jinde test shodí.
- Warm-up přihlášení běží v prohlížeči daného jobu (`warm-up-<prohlížeč>`), job Firefoxu nebo WebKitu tedy nepotřebuje
  Chromium.
- Na macOS v sandboxu agenta Firefox nenastartuje („Could not find profile folder“); Firefox a WebKit se lokálně
  pouštějí v kontejneru `mcr.microsoft.com/playwright:v1.65.1-noble` (`--network host`).
- Žádné pevné čekání: stav se čeká přes `expect`/`expect.poll` a `networkidle`. Jediné okno je 3 s v `budgets.spec.ts`
  (MF-05: skript stažený po nečinnosti sítě shodí test), převzaté z W8 a popsané v [nfr.md](../nfr.md).
- Testovací uživatelé jen z realmu `infra/keycloak/realm-mish.json` (hesla se čtou odtud). Chybné heslo ve scénáři je
  záměrně jednoduchá hodnota.
