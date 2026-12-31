# @mish/service-kit

Sdílené jádro backendu modulárního monolitu (`apps/api`, #17). Moduly importují jen z `@mish/service-kit`
(veřejné API v `src/index.ts`); testovací pomůcky jsou v `@mish/service-kit/testing` a
`@mish/service-kit/testing/mongo` a lint je mimo `*.test.ts` nepustí.

| Oblast | Kde | Pravidla |
|---|---|---|
| JWT, matice oprávnění, `@Operation` | `src/auth`, `src/authz`, `src/nest` | AUTH-021 `checkOrder`, D2, D6, D7 ([`docs/security/README.md`](../../docs/security/README.md)) |
| `Result` / `Problem`, konfigurace, ECS logy, audit, health, odolnost | `src/result`, `src/config`, `src/logging`, `src/audit`, `src/health`, `src/resilience` | KD-02, KD-05, R8, R9, AS-07 |
| Transakce | `src/mongo` | AS-03 |
| Outbox a události | `src/events`, `src/outbox` | AS-03, AS-04, T-B3-04 |
| Fronta úloh | `src/queue` | AS-02, R17, T-B3-05, T-B4-07 |
| `Idempotency-Key` | `src/idempotency` | OPS-006, AS-04 |
| Antivirus (krok `VIRUS_SCAN`) | `src/antivirus` | ADR 0001, D3, T-B4-01..03 |
| Úklid | `src/async/cleanup.ts` | AS-06 (kostra) |

## Asynchronní jádro (W7)

Všechno běží v procesu app (ADR 0001: žádná sedmá komponenta). Mongo musí být replica set: transakce
přes více dokumentů jinak nefungují (integrační testy proto pouští replica set v Testcontainers).

**Transakce.** Session a transakci otevírá jen `withTransaction(client, async (session) => …)`; `client` je
klient aplikace (`KIT_MONGO`), v úloze `job.client`. Driver po přechodné chybě (i po konfliktu zápisu) spustí
práci **znovu**: každý zápis dostane `session` a co práce nastavuje mimo sebe, na začátku vynuluje. Očekávané
odmítnutí se vyhodí jako `TransactionAbort(appError)`: nezapíše se nic, neopakuje se a volající ho kolem
transakce převede na svůj `Result`. Ostatní chyby projdou beze změny. Volání uvnitř jiného by byla druhá,
nezávislá transakce: dál se předává `session`.

**Události (outbox).** Modul zapíše data a událost v jedné transakci:
`publisher.publish(session, { type: 'ModelProcessed', version: 1, aggregate: { type: 'model', id }, data })`.
Mimo transakci `publish` odmítne. Obálka nese `eventId`, `type`, `version` (verze schématu události),
`occurredAt` a `correlationId` (z požadavku). Data nesou ID, ne obsah psaný uživatelem (T-B3-06).
Relay v procesu (`OutboxRelay`) bere čekající události podle pořadí s lhůtou (lease) a doručuje je
konzumentům zaregistrovaným v `onModuleInit` (`relay.register({ name, types, handle })`). Doručení je
„aspoň jednou“; konzument je v účinku „právě jednou“, protože jeho zápisy a záznam o zpracování
(`name` + `eventId`) jdou v jedné transakci přes předanou `session`. Proto se `name` konzumenta nemění.
Po `maxAttempts` selháních jde událost do stavu `dead` a do logu řádek `error` s `event.action: dead-letter`
(podklad pro alert, #96). `MalformedEventError` (událost mimo registr aplikace, `readEvent`,
`interface EventCatalog`) jde do `dead` hned při prvním pokusu ([katalog](../../docs/events.md)). Selhání je
**každá** chyba konzumenta, i duplicitní klíč z jeho vlastních zápisů; jako „už zpracováno“ platí jen nalezený záznam o zpracování (DEVCR M3). Zveřejněné události maže TTL index po 7 dnech.
Mrtvé události dostanou `deadAt` a TTL index `deadAt_ttl` (jen nad `status: 'dead'`) je smaže po
`OUTBOX_DEAD_RETENTION_DAYS` (výchozí 365 dní, 7–395: ne déle než retence učebních záznamů s pseudonymem, R73; #317).
Změnu hodnoty převezme index při dalším startu: relay ho smaže a založí znovu (uživatel aplikace má jen `readWrite`,
bez `collMod`, T-B3-03). Když to selže, zapíše `warn` s `event.action: dead-ttl-index-failed`, ostatní indexy založí
tak jako tak a do dalšího úspěšného startu platí stará lhůta (nebo index chybí a mrtvé záznamy čekají; dřív se nesmaže
nic). Před vypršením lhůty je provozovatel doručí znovu nebo smaže (runbook analytiky).

**Pořadí není zaručené.** Relay bere události podle `availableAt` a `createdAt`; událost, která čeká na nový
pokus (backoff), předběhnou pozdější události, i stejného agregátu. Konzument proto nesmí na pořadí spoléhat:
musí být na pořadí nezávislý, nebo porovnat verzi (např. `version` agregátu v `data`) a starší změnu přeskočit.

**Pool.** Relay a konzumenti běží na poolu požadavků (`KIT_MONGO`), ne na poolu workeru: konzumenti mají být
lehcí (zápis do vlastní kolekce, založení úlohy). Těžkou práci konzument předá do fronty (`queue.enqueue` se
stejnou `session`), ta běží na odděleném poolu.

**Fronta úloh.** `queue.enqueue({ kind, payload }, { session })` ve stejné transakci jako data. `QueueWorker`
bere úlohy atomicky s lhůtou, kterou za běhu prodlužuje; úlohu mrtvého workeru po vypršení lhůty převezme
jiný. Neúspěch = nový pokus po `base · 2^(n−1)` (strop), po `maxAttempts` (výchozí 3) stav `dead`, alertový
řádek a háček `onDead`. Každý druh má vlastní limit souběhu (`QUEUE_MODEL_PROCESSING_CONCURRENCY` pro těžké
zpracování modelu) a všechny dohromady `QUEUE_MAX_CONCURRENCY`; worker má vlastní pool spojení do Monga
(`QUEUE_POOL_SIZE`), oddělený od obsluhy požadavků (bulkhead). Pokus nad `timeoutMs` se zruší signálem a
počítá se jako selhání – ale až když handler skončí: do té doby drží slot i lhůtu, takže se úloha nikdy
nespustí dvakrát souběžně a limity souběhu platí i pro handler, který signál ignoruje (DEVCR M2; takový handler
je chyba, log ho hlásí). Výjimkou je druh s `returnSettles`, jehož handler se normálně vrátí jen s uloženým
výsledkem: takový návrat je úspěch i po `timeoutMs` (operace, #566). Úlohu, kterou mezitím převzal jiný worker, původní worker už nezapíše jako selhanou ani
`dead` (DEVCR m1). **Fencing:** finální zápisy handleru patří do transakce s `job.fence(session)`; ta selže,
když lhůtu drží někdo jiný, takže zastaralý pokus nic nepotvrdí (operace to dělají pro svůj koncový stav).
**Výsledek, který nejde zapsat** (výpadek Monga): worker zapíše `warn` s `event.action: job-outcome-unrecorded`,
uvolní slot a pokračuje; úloha zůstane `running` a po vypršení lhůty ji někdo převezme (pokus se počítá, po
posledním jde rovnou do `dead`). Doručení je tedy „alespoň jednou“: handler musí snést druhé spuštění.
**Zaseknutý handler** (ignoruje signál a nikdy neskončí – porušení AS-07, každé externí volání má mít timeout):
po `timeoutMs` + `stuckGraceMs` (výchozí 2 × `timeoutMs`) zapíše worker jednou řádek `error` s
`event.action: job-stuck` (podklad pro alert, #96). Slot zůstane obsazený: uvolnit ho by znamenalo spustit další
pokus vedle stále běžícího (M2), tedy dvojí zpracování a porušený limit souběhu. Zaseknutý handler proto stojí jeden
slot svého druhu až do restartu procesu; alert je signál k restartu. Při vypnutí aplikace dostanou běžící úlohy
lhůtu `QUEUE_SHUTDOWN_GRACE_MS` (7 s, pod výchozími 10 s `docker stop`), pak se zruší a vrátí do fronty bez
započítaného pokusu; kdo ani po zrušení do `abortWaitMs` (1 s) neskončí, toho `stop()` nechá být: neobnovuje mu
lhůtu ani nezapíše jeho výsledek a před návratem počká na zápisy, které už odeslal (obnovy lhůty, výsledky; DEVCR r3-1), takže úlohu po vypršení lhůty převezme jiná instance (DEVCR n1). Lhůta úlohy
nese i číslo pokusu, takže zastaralý pokus téhož workeru nic nezapíše ani přes `fence` (DEVCR n2). `WORKERS_ENABLED=false` vypne relay, worker i
úklid (nástroje, testy).

**Operace.** Zdroj `/operations` (stav, SSE, zrušení) je modul `apps/api/src/modules/operations`; modul,
který operaci spouští, zavolá `OperationsService.start(session, …)` ve své transakci a vrátí `202` +
`Location`. Co druh operace dělá, registruje `OperationsService.registerKind(kind, { run, cancellable, … })`.
**Úklid po neúspěchu** patří do háčku `onFailed`, ne do handleru podle čísla pokusu: volá se, když operaci už žádný
pokus nedokončí (úloha `dead` po chybách, timeoutech i ztracených lhůtách, nebo úloha chybí), před přechodem do
`failed`. Dokud hází výjimku, operace zůstane nedokončená a periodická kontrola `operations.failed-cleanup` ho volá
znovu. Běží bez lhůty, i dvakrát a souběžně: každý zápis podmíní tím, že data pořád patří této operaci.
**Opakovaný běh** (#566): kdo mění data, ukončí operaci ve stejné transakci (`ctx.succeed(session, …)`,
`ctx.fail(session, …)`), takže druhé spuštění nic nedělá. Co potřebuje jen nedokončená operace (nahraný soubor),
maže háček `onFinished`: volá se po zápisu koncového stavu a znovu, když opakovaná úloha najde operaci hotovou nebo po ní skončí jako `dead`.

**`Idempotency-Key`.** `@Operation(op, { idempotency: 'required' | 'optional' })` podle kontraktu
(`IdempotencyKeyRequired` / `IdempotencyKey`). Interceptor běží po guardu, takže oprávnění je první
(AUTH-021). Klíč platí pro dvojici uživatel + klíč 24 h (TTL); stejný požadavek vrátí uloženou odpověď
s `Idempotent-Replay: true` bez druhého zápisu, jiný požadavek se stejným klíčem `422 IDEMPOTENCY_KEY_MISMATCH`,
chybějící povinný klíč `400`. Ukládají se jen úspěšné odpovědi; neúspěšný pokus klíč uvolní. Souběžný
duplikát počká na první požadavek (`waitMs`). Běžící požadavek prodlužuje zámek klíče každou třetinu `lockMs`,
takže i dlouhé nahrávání si klíč drží; převzít jde jen zámek, který se přestal prodlužovat (požadavek zemřel), a
zápisy původního požadavku jsou pak oplocené tokenem zámku (DEVCR m2). Otisk zahrnuje i query string. Transakce, která zapisuje,
volá `noteIdempotentWrite(session, { id })` (#737): takový klíč se neuvolní ani nepřevezme, a když se k němu
nepodařilo uložit odpověď, opakování dostane `409 REQUEST_ALREADY_DONE` s `params.id`.

**Antivirus.** `ClamdScanner` posílá soubor clamd přes `INSTREAM` s timeoutem a circuit breakerem.
Čistý je jen přesně `stream: OK` ukončené NUL, které přišlo až po konci proudu. `FOUND` = zavirovaný;
`INSTREAM size limit exceeded` a `Heuristics.Limits.Exceeded.* FOUND` (AlertExceedsMax) = `size-limit` (soubor
nikdy neprojde); odpověď bez NUL, useknutá, neznámá nebo předčasná odpověď, výpadek, timeout a otevřený obvod =
chyba (DEVCR M1). `virusScanStep` z chyby (kromě `size-limit`) udělá výjimku, takže fronta úlohu zopakuje a
nakonec ji pošle do dead-letter; cesta „chyba → čistý“ neexistuje (T-B4-02, T-B4-03).

**Úklid (AS-06).** Moduly registrují úklidové úlohy do `CleanupRegistry`; kit je spouští v opakované úloze
`kit.cleanup` (`CLEANUP_INTERVAL_S`). Selhání jedné nezastaví ostatní, ale úloha pak selže, aby opakované
selhání skončilo alertem.

## Veřejné routy (`@Public`)

Každá route má `@Operation` nebo `@Public`, jinak app nenaběhne (RouteCheck). `@Public` má dvě podoby:

- **`@Public()`** – sonda bez dat, jen `GET` na cestách z `PROBE_ROUTES` (`health`, `health/live`,
  `health/ready`, `ping`; bez globálního prefixu). Jinde zastaví start.
- **`@Public('<operationId>')`** – operace ze seznamu `public` matice (v kontraktu `x-mish-public: true`), např.
  `ingestRumEvents` (R23) a `getWebFlags` (R22). Token se nečte. Záznam v `public` nese `method` a `path` operace
  a route ji musí mít přesně tu (bez globálního prefixu), jen na metodě, ne na třídě, a jen jednou; jinak start
  zastaví (`matrix.publicRoutes`). Shodu `method`/`path` se seznamem a kontrakty hlídá check-matrix
  ([`docs/security/README.md`](../../docs/security/README.md#vazba-na-kontrakty)).
- Cesta zadaná polem (`@Get(['a', 'b'])`) je víc rout najednou, proto ji veřejná route mít nesmí.
- RouteCheck porovnává cestu bez globálního prefixu a **bez verze**: s `enableVersioning(VersioningType.URI)` by
  veřejná operace vázaná na `samples/ingest` odpovídala i na `/v9/samples/ingest` (pořád jedna route a pořád
  operace ze seznamu). App verzování URI nepoužívá; kdyby ho zavedla, musí ho RouteCheck i záznamy `public` znát.
- Operace ze seznamu `public`, kterou žádná route neváže, start nezastaví: je jen nedosažitelná (selže zavřeně,
  `404`). Povinnou vazbu kit nevynucuje, protože testy kitu i modulů skládají app jen z části controllerů; že
  `getWebFlags` a `ingestRumEvents` v app opravdu odpovídají, hlídají testy modulů `flags` a `rum`.

Veřejná route si musí sama omezit tvar a velikost vstupu. `applyServiceKit(app, { bodyLimits: { '/api/rum': '8kb' } })`
dá cestě menší limit těla než výchozích 100 kB (větší tělo = `413` ještě před parsováním).
**Větší** limit dává jen podoba `{ limit, roles }` (např. 2 MiB pro dokument kapitoly, T-B7-04): tělo se přečte a
parsuje až po ověření tokenu s jednou z rolí. Komukoli jinému zůstane výchozí limit a větší tělo se zahodí bez
čtení do paměti a bez parsování (`UNREAD_BODY`), takže guard odpoví `401`/`403` podle `checkOrder` (DEVCR-M2-5 MAJOR-1).
Holý řetězec větší než 100 kB by velké tělo četl od kohokoli ještě před autentizací, proto se tak nepoužívá.

`applyServiceKit` také nastaví výchozí hlavičky odpovědí (#367, ASVS 8.2.1, 14.3.3): `Cache-Control: no-store`
(také problem+json z guardu a odpovědi před Nest, např. `413`) a vypne `X-Powered-By`. Operace s vlastní cache politikou ji
nastaví sama (`@Header('Cache-Control', …)` nebo `res.setHeader`) a výchozí hodnotu tím přepíše.

### Metoda a typ těla (`checkOrder` `method`, `media-type`, #368)

- **405.** `applyServiceKit` vloží před parsery těla `methodGate`: cesta, kterou router zná, ale ne s touto
  metodou, dostane po ověření tokenu `405` problem+json s hlavičkou `Allow`. Seznam metod se čte z routeru
  Express (registrované trasy, tedy i globální prefix a citlivost na velikost písmen), ne z ručního seznamu;
  `HEAD` se uvádí u každé cesty s `GET` (Express ho obslouží z `GET` trasy, RFC 9110). `OPTIONS` je metoda jako
  každá jiná. Bez platného tokenu `401` i na otevřených cestách (sondy, veřejné operace), při výpadku klíčů
  `503`. Neznámá cesta jde dál k `404` routeru.
- **415.** Guard hned po autentizaci (u veřejné operace jako první krok) odmítne tělo jiného typu než
  `application/json`, pokud route bere JSON tělo (`@Body()`). Route, která čte proud sama (`@Req()`:
  nahrávání `multipart/form-data`, import z Moodlu), ani route bez těla typ nekontroluje. Nepodporovaná
  znaková sada nebo `Content-Encoding` JSON těla se taky odloží do guardu (`UNSUPPORTED_BODY`), tělo se nečte.
- Parsery Nestu nahrazuje kit: JSON čte `deferredJsonParser` a formulářový (urlencoded) parser není vůbec,
  takže tělo formuláře se nikdy neparsuje. `405` a `415` nemají vlastní kód: `REQUEST_INVALID` se stavem a
  obecným typem `about:blank` (jako `413`).

## Podmínky kontrolované až při zápisu

`checkOrder` matice končí krokem `write` (409). Některé podmínky buněk závisí na stavu, který se mění
souběžně, a rozhodnout je jde jen atomicky se zápisem: `cancellable` (operace je `queued`/`running`,
stav mění úloha) a `not-in-use` (model, M2). Pro ně platí (rozhodnutí W7-B):

1. Loader je pro autorizaci uvádí jako splněné (`conditions: { cancellable: true }`). Guard tedy rozhoduje
   jen o tom, *kdo* akci smí (role, `initiator`, `owner`…).
2. Modul je ověří podmíněným zápisem (`findOneAndUpdate` s podmínkou na stav) a při nesplnění vrátí 409
   (`OPERATION_FINISHED`, `MODEL_IN_USE`).
3. Generátor případů to ví z volby `writeStepConditions`: případ, kterému k povolení chybí jen taková
   podmínka, čeká 409, ne 403/404 (`cellCases(matrix, 'cancelOperation', { writeStepConditions: ['cancellable'] })`).
   Kdo neprojde guardem z jiného důvodu (cizí operace), dostane dál 403/404 podle buňky.

Poznámka u podmínky v `docs/security/permissions.yaml` (`conditions.cancellable.note`) říká totéž.

## Lokální testy

`pnpm --filter @mish/service-kit test` (a testy `apps/api`) spustí jeden kontejner Mongo replica set
(Testcontainers, `mongo:8.0.38` jako v `infra/compose.yaml`). Na Macu s Colimou:

```sh
export DOCKER_HOST=unix://$HOME/.colima/default/docker.sock
export TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE=/var/run/docker.sock
```

`MISH_TEST_MONGO_URL` místo kontejneru použije existující replica set (např. při opakovaném spouštění).
