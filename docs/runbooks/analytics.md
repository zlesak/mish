# Analytika učení – provoz

Runbook provozu analytiky učení (fáze 3, [ADR 0008](../adr/0008-analytika-uceni.md), AN-10). Co se sbírá, proč a kdo
co vidí, popisuje [docs/analytics.md](../analytics.md) (podklad pro pověřence); pravidla jsou v
[katalogu](../domain-rules.md#analytika-učení-an) (AN-001…AN-063), hrozby v
[analýze hrozeb](../security/threat-model.md#b11--učební-události-prohlížeč--příjem-outbox--analytics-export). Tady je jen
to, co dělá provozovatel nebo správce: zapnutí sběru, klíč pseudonymu, retence, export, výmaz a co sledovat.

## Kde data leží

| Co | Kde | Kdo zapisuje | Retence |
|---|---|---|---|
| Surové záznamy (T1 ze serveru, T2 z prohlížeče) | `analytics_statements` | konzument outboxu (T1), příjem `POST /api/learning-events` (T2) | TTL 395 dní nad `ts` (AN-003) |
| Učební události na cestě do modulu | `kit_outbox`, typ `LearningEventRecorded` | `chapters`, `assessment` ve stejné transakci jako zápis dat (AN-014) | předané: 7 dní po předání (TTL nad `publishedAt`); mrtvé (`dead`): `OUTBOX_DEAD_RETENTION_DAYS` (výchozí 365 dní) od dead-letteru (TTL `deadAt_ttl` nad `deadAt`, #317) |
| Námitka studenta | `analytics_preferences` (`_id` = pseudonym) | `PUT /api/analytics/me/preferences` | dokud ji student nevezme zpět (zpětvzetí dokument smaže) |
| Měsíční souhrny bez pseudonymu | `analytics_rollups` | denní úloha `analytics-rollup` (fronta) | bez limitu, jen skupiny k ≥ 5 (AN-006) |
| Soubory exportu | GridFS `analytics_exports.files` / `.chunks` | operace `analytics-export` | 24 h, pak úklid (AN-063) |

Zálohy (`infra/backup`, [backup-restore.md](backup-restore.md)) obsahují vše `analytics_*` automaticky; obnova jen
modulu: `restore.sh --module analytics` (kolekce i bucket `analytics_exports`). Záloha drží data nejvýš svou retencí
(12 měsíců, #128), tedy kratší dobu než surové záznamy.

## Zapnutí sběru po schválení pověřencem

Upozornění při prvním přihlášení (AN-070) se zobrazuje i s vypnutým sběrem a jeho věty jsou psané tak, aby platily
v obou stavech. Kdo ho skryl, po zapnutí sběru ho znovu neuvidí; jestli mu to říct jinak, rozhodne provozovatel s
pověřencem. Prohlášení o přístupnosti (`/info#accessibility`) má místa pro provozovatele: rozsah zákona č. 99/2019 Sb.
pro aplikaci, stav souladu a jeho posouzení, data a kontakt (#136).

Sběr smí běžet u skutečných studentů až po schválení pověřencem (#110, #33) a s textem pro studenty (#136). Do té doby
je v produkci `FEATURE_FLAGS` **bez** obou příznaků ([feature-flags.md](../feature-flags.md), ADR 0008 R74). E2E stacky
mají oba zapnuté (`e2e/scripts/stack.sh` je dopíše do env souboru stacku). Šablona `infra/staging.env.example` je
nechává vypnuté, protože z ní vychází i produkce; na lokálním staging-like stacku se dají zapnout v
`infra/staging.env`.

1. Před zapnutím: `ANALYTICS_LEARNER_KEY` je v `staging.env.sops` (oddíl Klíč níže; bez klíče produkce nenastartuje)
   a text stránky Informace (`#learning-analytics`) má místo zástupných míst `[DOPLNÍ PROVOZOVATEL]` schválené znění.
2. **Nejdřív jen server (T1):** v env souboru VM `FEATURE_FLAGS={"analytics.collect":true}` a nasazení
   (`infra/deploy/deploy.sh <verze>`, příznak se čte při startu). Ověření:
   - `GET /api/flags` (veřejné) neobsahuje `analytics.client` jako `true`;
   - student v profilu „Data o mém učení“ vidí „Zaznamenává se jen to, co při vašich akcích vidí server…“;
   - po otevření kapitoly studentem roste v jeho profilu „Otevření kapitoly“ (konzument doručí do několika sekund).
3. **Prohlížeč (T2), až to pověřenec schválí zvlášť:** `FEATURE_FLAGS={"analytics.collect":true,"analytics.client":true}`
   a nasazení. Ověření: v síťovém logu studenta jde nejvýš jedna dávka `POST /api/learning-events` za 30 s
   a při skrytí stránky, s hlavičkou `Authorization`, odpověď `202`.
4. **Bez doby čtení:** `"analytics.reading-time":false` ve `FEATURE_FLAGS` (výchozí je zapnuto) a nasazení. Prohlížeč
   dobu čtení neposílá, server ji nezapíše a dosah kapitoly i profil studenta napíšou, že se neměří (AN-047).
5. **Vypnutí (vypínač):** odebrat příznak a nasadit. `analytics.collect` vypnutý = producenti nic nevydají a příjem
   vrací `404`; `analytics.client` vypnutý = sběrač se po dalším načtení stránky nenačte a nic neposílá (AN-007); příjem na serveru řídí jen `analytics.collect`. Uložená data zůstávají a dobíhají retencí.

Učitelé a správci se nikdy nezaznamenávají (AN-012), ani se zapnutými příznaky.

## Klíč pseudonymu (`ANALYTICS_LEARNER_KEY`)

- **Vznik:** `infra/deploy/ensure-keys.sh [env-soubor]` zapíše `openssl rand -hex 32`, jen když proměnná chybí nebo je
  prázdná; nastavený klíč nikdy nepřepíše. Na VM patří do `staging.env.sops` (sops + age, [deploy.md](deploy.md)).
  App v produkci odmítne chybějící klíč, klíč kratší než 32 znaků, vývojový klíč a klíč s `local-staging-only`.
- **Kdo ho zná, může s přístupem k DB spojit pseudonym s osobou** (HMAC `sub`): je to pseudonymizace, ne anonymizace.
  Nikdy do logu, issue, chatu ani do repa; e2e a k6 ho čtou jen z env souboru testovacího stacku.
- **Rotace = nová řada pseudonymů** (R73). Převod starých pseudonymů na nové neexistuje (follow-up 7 v PLAN-AN). Rotovat
  **jen při úniku nebo podezření na únik klíče**, ne rutinně – rotace sama soukromí oslabuje (níže).

  **Co rotace bez dalšího kroku rozbije** (kód nemá „hranici rotace“; agregace počítají přes celou retenci):

  - **Prah k ≥ 5 přestane chránit.** Dosah kapitoly (`reach.ts`) počítá různé pseudonymy `k` přes všechny záznamy
    v retenci, bez časového okna. Student, který četl před rotací i po ní, je dva „studenti“: 3 skuteční čtenáři dají
    `learnerCount` 6, `sufficient: true`, a počty podkapitol se ukážou pro skupinu menší než 5 skutečných studentů.
    Stejně se zdvojí skupiny „Studia a výsledku“ a měsíční souhrn měsíce, ve kterém se rotovalo. Trvá to, dokud staré
    záznamy nedoběhnou retencí (až 395 dní).
  - **Námitky přestanou platit.** Námitka je uložená pod pseudonymem (`analytics_preferences`, `_id` = `k`), ne pod
    `userId`. Po rotaci ji nový pseudonym nemá: záznamy T1 ze serveru se zapisují vždy (námitka je jen vynechá
    z agregací a exportu), takže student s námitkou se do agregací a exportu vrátí, dokud námitku nepodá znovu.
    Studenty s námitkou neumíme oslovit jménem (to je účel pseudonymu).
  - **Výmaz** (`erase(sub)`, #110) spočítá pseudonym jen aktuálním klíčem: staré záznamy téhož studenta nenajde.

  **Postup (jediný, který kód podporuje: zahodit starou řadu, než se sběr zapne znovu):**

  1. Důvod rotace a čas zapsat do provozního deníku.
  2. **Vypnout sběr:** `FEATURE_FLAGS` bez `analytics.collect` i `analytics.client`, nasadit. Od teď se nic nového
     nezapisuje; námitku jde podat i s vypnutým sběrem (profil, `PUT /api/analytics/me/preferences` není za příznakem).
  3. **Zahodit starou řadu** (v kontejneru Monga na VM, `docker exec <projekt>-mongo-1 sh -c 'mongosh "mongodb://$MONGO_APP_USER:$MONGO_APP_PASSWORD@localhost:27017/$MONGO_DB?authSource=$MONGO_DB&directConnection=true" --eval …'`):
     `db.analytics_statements.deleteMany({})`, `db.analytics_preferences.deleteMany({})`,
     `db.kit_outbox.deleteMany({ 'envelope.type': 'LearningEventRecorded' })`; soubory exportu nechat doběhnout úklidem
     (24 h). Měsíční souhrny (`analytics_rollups`) nenesou pseudonym, ale **nepřežijí**: první nová námitka spustí
     přepočet všech měsíců v retenci z teď prázdných záznamů a jejich řádky smaže (`rollup.ts`). Je-li historie souhrnů
     potřeba, před smazáním je vyexportovat (`mongoexport --collection analytics_rollups`); na soukromí to vliv nemá. Zálohy starou řadu drží dál nejvýš do své retence (12 měsíců) – zapsat do deníku.
  4. **Nový klíč:** v env souboru VM řádek `ANALYTICS_LEARNER_KEY=` vyprázdnit, spustit `infra/deploy/ensure-keys.sh`,
     uložit do `staging.env.sops`. Starý klíč smazat: po kroku 3 nezbývají v DB záznamy, ke kterým by byl potřeba
     (výmaz ani přehled studenta), a uniklý klíč se nemá dál držet. Kopie v zálohách `staging.env.sops` doběhnou jejich
     retencí.
  5. **Oznámit studentům**, že dosavadní záznamy byly smazány a že kdo měl námitku, musí ji podat znovu; nechat lhůtu
     (např. 14 dní) s vypnutým sběrem.
  6. Zapnout `analytics.collect` (a podle schválení `analytics.client`), nasadit.

  **Bez kroku 3** (stará řada doběhne retencí) platí všechny tři výše uvedené vady až 395 dní: dosah, studium
  a souhrny nejsou k-anonymní a námitky z doby před rotací neplatí. To je jen vědomě přijaté riziko s rozhodnutím
  pověřence, zapsané jako T-AN-R5 / T-AN-R8; starý klíč pak zůstává offline (sops, oddělený klíč age) do uplynutí
  retence, aby šel provést výmaz staré řady.

## Změna retence surových záznamů

Retence je TTL index `ts_ttl` z migrace `apps/api/migrations/20261203000000-analytics-indexes.cjs` (395 dní) a konstanta
`ANALYTICS_RAW_RETENTION_DAYS` v `apps/api/src/modules/analytics/statements.ts` (profil studenta ji ukazuje). Změna
(rozhodnutí pověřence, #110):

1. Nová migrace (nikdy úprava té staré): `dropIndex('ts_ttl')` na `analytics_statements` a `createIndex({ ts: 1 },
   { name: 'ts_ttl', expireAfterSeconds: <dny × 86400> })`; `down()` vrací původních 395 dní (jen ruční použití, D8).
   **Ne `collMod`:** migrace běží při startu app pod uživatelem aplikace (`MONGO_URL`, jen `readWrite`,
   `infra/mongo/init-app-user.js`, T-B3-03), který `collMod` nesmí – start by selhal. Mezi smazáním a založením indexu
   se jen nic nemaže (#317 ověřil drop + create pod `readWrite`). Chybu `27` (index nenalezen) u `dropIndex` ignorovat
   jako `relay.ts`: když app spadne mezi smazáním a založením, migrace není zapsaná a při dalším startu běží znovu.
2. Konstanta `ANALYTICS_RAW_RETENTION_DAYS`, text stránky Informace („13 měsíců“ je v `info.json` `analyticsText`,
   InfoPage.tsx na konstantu odkazuje), `docs/analytics.md` (Retence) a [katalog](../domain-rules.md) AN-003.
3. **Zkrácení** smaže starší záznamy hned při dalším průchodu TTL monitoru (každých 60 s): rozhodnutí je nevratné.
   **Měsíční souhrny** starších měsíců zůstávají (nejdou přepočítat, viz Známé limity) – pokud má pověřenec souhrny
   omezit také, je to samostatná úloha (dnes bez limitu).
4. Prodloužení se týká jen záznamů, které ještě existují.

## Export pro výzkum

Jen správce (AN-060); bez UI ve fázi 3, přes API s tokenem správce:

```bash
# 1) spustit (období [from, to), nejvýš 13 měsíců; volitelně jen kvíz nebo jen kapitola)
curl -sS -X POST "$BASE/api/analytics/exports" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -H "Idempotency-Key: $(uuidgen)" \
  -d '{"from":"2027-02-01T00:00:00+01:00","to":"2027-07-01T00:00:00+02:00","quizId":"<id>"}'
# → 202 s operací; 2) stav operace, dokud není succeeded
curl -sS "$BASE/api/operations/<operationId>" -H "Authorization: Bearer $TOKEN"
# 3) stáhnout do 24 h (jen správce, který export spustil; jiný správce 403)
curl -sS -o export.ndjson "$BASE/api/analytics/exports/<operationId>/file" -H "Authorization: Bearer $TOKEN"
```

- Soubor je NDJSON xAPI 1.0.3, pseudonymy i id statementů překlíčované náhodným klíčem jednoho exportu (dva exporty
  nejdou spojit podle id), čas jen na hodinu UTC, doby v celých sekundách, bez čísla pokusu, času odpovědí a klíče
  kvízu (AN-061, AN-062).
- **Je to pseudonymní osobní údaj, ne anonymní data:** kdo má přístup k výsledkům kvízů (provozovatel, záloha), přiřadí
  řádek dokončení kvízu podle hodiny, skóre a délky pokusu téměř jednoznačně a s ním všechny řádky téhož studenta;
  dva exporty s překrývajícím se obdobím jdou spárovat. Export proto předávat jen podle dohody o použití dat s
  pověřencem (otázka 5 v [docs/analytics.md](../analytics.md#otevřené-otázky-pro-pověřence)), nikdy veřejně.
- **Student s námitkou se do exportu nedostane** (AN-9: export vynechá pseudonymy s platnou námitkou; když se námitky
  nedají přečíst, export selže, ne aby je vynechal). Záznamy exportované **před** podáním námitky ale zůstávají u
  příjemce: MISH je nemůže stáhnout zpět a export nese jen překlíčovaný pseudonym, takže je příjemce ani nenajde.
  Dohoda o použití dat proto musí říct, jak příjemce s námitkou podanou po předání naloží (otázka pro pověřence).
- Spuštění se audituje (`analytics.export`, iniciátor, období, filtr, počet záznamů; AUD-010); stažení se záměrně
  neaudituje – stáhnout smí jen ten, kdo export spustil. Výzkumníkovi předat soubor mimo MISH a záznam o předání vést mimo aplikaci.
- Velký export (stovky tisíc řádků) běží jako operace na frontě (souběh 1, timeout 30 min); paměť je omezená
  kurzorem, ale velikost nad ~1 M záznamů se neměřila (AN-9).

## Výmaz osobních dat studenta

Port `AnalyticsPublicApi.erase(sub)` smaže záznamy, námitku a záznamy outboxu `LearningEventRecorded` s pseudonymem
studenta ve všech stavech (AN-004); je idempotentní. **Žádná routa ho dnes nevolá:** operaci výmazu osobních dat
(kdo ji spouští, přes všechny moduly, e2e celého výmazu) přináší #110 (M4). Do té doby:

- výmaz na žádost studenta = záznam v provozním deníku a výmaz spuštěný ručně skriptem v kontejneru app až s #110
  (provizorní ruční zásah do DB se nedělá – pseudonym spočítá jen app s klíčem);
- soubory exportu, které už výzkumník stáhl, výmaz v MISH nezasáhne (odpovědnost příjemce podle dohody);
- měsíční souhrny pseudonym nemají, výmaz se jich netýká.

## Co sledovat

| Signál | Kde | Co dělat |
|---|---|---|
| `learning-rate-limited` (warn, `mish.analytics`) | log app | limit 120 událostí/min na uživatele nebo 6 000/min na proces: jednotlivě klient mimo sběrač; hromadně spočítat, zda nepřibyla zátěž (k6 `learning.js`: 300 studentů × 3 události × 2/min = 1 800/min) |
| `429` na `/api/learning-events` v access logu nginx | log nginx, zóna `learning` | 20 r/s na IP, burst 40: víc než ~600 studentů za jedním NAT; zvýšit zónu po měření |
| `learning-ingest` `mish.analytics.dropped` > 0 | log app (jen počty) | události nad nečitelnými objekty (koncept, smazaná kapitola): občas normální, trvale = chyba klienta |
| Dead-letter `LearningEventRecorded` | log app (`error`, `event.action: dead-letter`), outbox (`status: 'dead'`, `deadAt`) | konzument selhal 8×, nebo jednou u záznamu mimo schéma (`error.message` `malformed event at …`): prověřit log `analytics` a záznam doručit znovu (`status` zpět na `pending`, `attempts: 0`; meze 7 a 30 dní z [katalogu událostí](../events.md) se ho netýkají: zápis má `_id` = `eventId`), nebo smazat. Jinak ho TTL smaže `OUTBOX_DEAD_RETENTION_DAYS` (výchozí 365 dní) po `deadAt` – nese pseudonym, nenechávat ho ležet déle, než je nutné. Znovu doručený záznam z TTL indexu vypadne (index je jen nad `dead`); když umře znovu, dostane nové `deadAt` |
| Úloha `analytics-rollup` | fronta | běží denně (sdílený klíč `recurring:analytics-rollup`); námitka spustí přepočet |
| Počet záznamů `analytics_statements` | `db.analytics_statements.estimatedDocumentCount()` | spouštěč R82: > 20 M záznamů nebo p95 přehledu > 1 s → plán Kafka/ClickHouse |

## Známé limity

- Souhrn měsíce, jehož surové záznamy už retence smazala, nejde přepočítat: námitka podaná později ho nezmění (anonymní
  počty, k ≥ 5); nejstarší měsíc částečně smazaný TTL počítá jen to, co zbylo (AN-8, docs/analytics.md).
- Když námitka přijde ve chvíli, kdy denní přepočet už běží, je souhrn měsíce, který ten běh spočítal, zastaralý až do
  dalšího denního běhu (nejvýš 24 h; sdílený klíč úlohy, AN-8 kolo 3).
- Jiná otevřená karta studenta posílá po námitce dál, dokud se nenačte znovu; server dávky odmítne (S11). Dávka, která
  už je na cestě ve chvíli uložení námitky, se ještě uloží (příjem čte námitku na začátku zpracování); agregace a export
  studenta s námitkou vynechají celého.
- Mrtvé záznamy outboxu (`dead`) maže TTL `OUTBOX_DEAD_RETENTION_DAYS` od dead-letteru, ne od vzniku události (#317):
  událost, která před dead-letterem čekala v outboxu přes 30 dní, nebo znovu doručená a znovu mrtvá, přežije retenci
  surových záznamů (T-AN-R10).
- Export vynechá studenty s námitkou, ale co už bylo předáno, zůstává u příjemce.
- Export je spojitelný s DB pro toho, kdo čte výsledky kvízů (viz Export).
- Úplné zhrubnutí exportu (minuty, bez délky, den, zamíchané pořadí) je otevřená otázka 5 pro pověřence.
