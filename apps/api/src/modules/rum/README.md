# Modul `rum` – příjem RUM

`POST /api/rum` ([kontrakt](../../../../../docs/api/rum.yaml)) přijme dávku web-vitals a chyb z prohlížeče
(balíček `@mish/rum`, který shell spouští v `apps/shell/src/observability/rum.ts`) a zapíše každou událost jako jeden ECS řádek
s `event.dataset: mish.rum` (ADR 0004 R23, FE-07). Nic neukládá do databáze.

## Proč je veřejný a čím je chráněný

`sendBeacon` neumí hlavičku `Authorization` a chyby vznikají i před přihlášením, proto je operace v seznamu
`public` [matice](../../../../../docs/security/permissions.yaml) a route má `@Public('ingestRumEvents')`
(`anonymous` žádnou buňku nemá). Ochrany podle T-B1-06, v pořadí, v jakém se uplatní:

1. **Velikost těla ≤ 8 kB** – vlastní parser pro `/api/rum` v `configure-app.ts` (`RUM_BODY_LIMIT`), větší tělo
   je `413` dřív, než se přečte.
2. **Celková pojistka objemu logu** (`RumRateLimit`): nejvýš 3 000 **událostí** (= řádků `mish.rum`) za
   minutu pro celý proces; dávka, která se do zbytku rozpočtu nevejde, dostane celá `429` s `Retry-After`,
   nic se nezapíše, jedno varování za okno. Počítají se události, ne dávky (DEVCR-V4 F6: 600 dávek × 20
   událostí by bylo 12 000 řádků za minutu). Je to **pojistka proti zahlcení logů, ne limit po IP**: jeden
   klient ji může vyčerpat a do konce okna RUM pro všechny zastavit – přijato, data jsou orientační. Limit po IP
   je **`limit_req zone=rum`** v nginx na `location ~* ^/api/rum/?$` (20 r/s, burst 100 na IP;
   `infra/nginx/templates/default.conf.template`). App důvěřuje jednomu hopu proxy (`trust proxy` = 1), IP se ani tak
   nezapisuje.
3. **Vypínač `rum`** (`@RequireFlag('rum')`, [příznaky](../../../../../docs/feature-flags.md)): vypnuto = `404`.
4. **Přísné schéma** (`rum.schema.ts`, `ZodBody`): jen známá pole v dávce i v každé události, výčet metrik,
   šablona routy (ne skutečná cesta), verze vydání, nejvýš 20 událostí; cokoli navíc (`sub`, `email`, `url`, …)
   = `400` a nezapíše se nic z dávky.

## Brána (#1048)

Brána `POST /api/rum` do běžného přístupového logu **nezapisuje** (adresa počítače, `Referer`, prohlížeč). Zapíše jen
požadavek, který skončil jinak než 2xx/3xx, a to bez nich: čas, metodu a cestu, stav, stav od app a id požadavku
(`mish_rum` v `infra/nginx/templates/default.conf.template`). Chybové řádky nginx k jednotlivým požadavkům této cesty
(odmítnutí limitem, nedostupná app) adresu a stránku nesou a přeformátovat je nejde, proto je má cesta vypnuté
(`error_log … crit`). Hlídá to `tools/ci/tests/gateway-request-id.test.ts`.

## Co se zapisuje (FE-07)

Jen pole s **uzavřeným formátem** (rozhodnutí main k DEVCR-V4 F4): šablona routy (`mish.rum.route`; statický
segment = slova z malých písmen spojená jednou pomlčkou, max. 30 znaků, např. `/moje-studium`; číslice, velká
písmena, `--` a pomlčka na kraji = `400` – kolektor posílá šablony z routeru, tohle je pojistka na serveru), remote
(`mish.rum.remote`: jen `shell`, remoty z `tools/mf-config` nebo `Other`, jinak `400`), verze vydání (`400`, není-li to verze), rodina a hlavní verze
prohlížeče (`user_agent.name`, `user_agent.version`, odvozené z `User-Agent`), hodnota metriky a třída chyby
(`error.type`: identifikátor, jinak `Other`) a u pádu nebo nenačtené části bez id požadavku kód, který stránka
ukázala (`mish.rum.fault`, přesně tvar `3F9A-C21B`, jinak `400`; #993). Jediný volný text je `error.message`: e-mail (i s diakritikou
a `%40`), URL, cesta (i Windows), IPv4, telefon, ID, token a dvojice `token=`/`code=`/… se nahradí zástupným znakem a text se zkrátí na 200 znaků
(`@mish/rum/privacy`, stejný kód jako v prohlížeči). Nezapisuje se `User-Agent`, IP,
uživatel ani cookies. Data jsou orientační, ne podklad pro rozhodnutí o uživateli.
