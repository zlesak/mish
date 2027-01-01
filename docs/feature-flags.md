# Příznaky funkcí

Systém příznaků funkcí platí už ve v1 (rozhodnutí [D4](adr/README.md#rozhodnutí-m0), zásada PR-02):
nehotová funkce se schová za příznak, malé PR jdou do `main` a funkce se zapne vydáním. Provider je
podle [ADR 0004 R22](adr/0004-nastroje-platformy-v1.md#r22--příznaky-funkcí-openfeature-s-providerem-z-konfigurace)
**konfigurace vydání**: jedno API OpenFeature v backendu i ve webu, takže pozdější provider nad Mongem
pro pilotní skupinu (#103) se vymění bez změny kódu funkcí.

## Seznam aktivních příznaků

Zdroj pravdy je typovaný seznam `FLAGS` v [`packages/flags/src/flags.ts`](../packages/flags/src/flags.ts);
tato tabulka ho opisuje a mění se ve stejném PR.

| Příznak | Výchozí | Web | K čemu | Issue | Odstranit, až |
|---|---|---|---|---|---|
| `rum` | zapnuto | ano | Vypínač RUM: vypnuto = shell nic neposílá a `POST /api/rum` vrací 404. | #96 | RUM poběží jedno vydání na stagingu, aniž by zahltil logy (výstup M1, W11/W13). |
| `models.conversion` | zapnuto | ne | Vypínač kroku `CONVERT` operace `model-processing` (OBJ/GLB → GLB s Meshopt, ADR 0005 R28/R29): vypnuto = modely se servírují, jak byly nahrané, `viewerFileId` zůstane `null`. | #140 | Převod poběží jedno vydání na stagingu bez selhaného nebo pomalého zpracování (výstup M2, M2-14). |
| `chapters.moodle-import` | zapnuto | ano | Vypínač importu z Moodlu: vypnuto = `POST /api/chapters/imports/moodle` vrací 404 a remote kapitol skryje „Importovat z Moodle“. | #115 | Import poběží jedno vydání na stagingu se skutečnými exporty z Moodlu bez incidentu s archivem (výstup M2 + 1 vydání). |
| `analytics.collect` | vypnuto | ne | Sběr učebních událostí na serveru (T1) a příjem z prohlížeče ([ADR 0008](adr/0008-analytika-uceni.md) R74): vypnuto = producenti v `chapters` a `assessment` nic nevydají a `POST /api/learning-events` vrací 404. V produkci vypnuto do schválení pověřencem (#110); na stagingu a v e2e zapnuto. Přidává AN-2. | #33 | Pověřenec schválí sběr (#110, #33) a sběr poběží jeden semestr bez incidentu. |
| `analytics.client` | vypnuto | ano | Sběrač učebních událostí v prohlížeči (T2, `@mish/learning`, ADR 0008 R74, R78): vypnuto = remoty sběrač nenačtou a nic neposílají (učitel a administrátor ho nenačtou nikdy, AN-012). Sběrač přidává AN-7; serverový příjem hlídá `analytics.collect`. V produkci vypnuto do schválení pověřencem; na stagingu a v e2e zapnuto. | #33 | Pověřenec schválí sběr z prohlížeče (#110, #33) a sběr poběží jeden semestr bez incidentu. |
| `analytics.reading-time` | zapnuto | ano | Nastavení provozovatele (AN-047): vypnuto = doba čtení podkapitoly (`subchapter-dwell`) se neměří, prohlížeč ji neposílá, server ji neukládá a přehledy píší, že se neměří. Jiných záznamů se netýká. | #1003 | Neodstraňuje se (trvalé nastavení). |

## Jak to funguje

- **Konfigurace.** Proměnná prostředí `FEATURE_FLAGS` s objektem JSON, např. `FEATURE_FLAGS='{"rum":false}'`.
  Chybějící příznak má výchozí hodnotu ze seznamu. Neznámý klíč (překlep, odstraněný příznak), špatný typ nebo
  neplatný JSON zastaví start app (KD-05, jeden řádek ECS `fatal` s `event.reason: config`).
- **Backend.** `@mish/flags/server` nastaví OpenFeature server SDK s providerem z konfigurace
  (`TypedInMemoryProvider`). Modul app `flags` dává `@RequireFlag('<příznak>')`: route za vypnutým příznakem
  odpoví `404 NOT_FOUND` (klient nerozliší nehotovou funkci od neexistující). Hodnotu v kódu modulu čte
  `ServerFlags.isEnabled(name)` (token `FEATURE_FLAGS`).
- **Web.** `GET /api/flags` ([kontrakt](api/flags.yaml)) vrátí hodnoty příznaků s `web: true`. Je veřejný
  (seznam `public` v [matici](security/permissions.yaml)), protože vypínač RUM platí i před přihlášením;
  odpověď je pro každého stejná, bez pravidel cílení a bez čehokoli o uživateli, s
  `Cache-Control: public, max-age=60`. `@mish/flags/web`: `initWebFlags()` načte hodnoty jednou při startu
  shellu (`apps/shell/src/bootstrap.tsx`; na výsledek se před prvním vykreslením čekat nemusí), `useFlag('<příznak>')` je hook pro
  React: do načtení vrací výchozí hodnotu a po načtení komponentu překreslí. Když požadavek selže nebo do 3 s
  neodpoví (`timeoutMs`), platí výchozí hodnoty ze seznamu a do konzole jde jedno varování. `@mish/flags/web`
  má 8 530 B gzip -9 (s OpenFeature web SDK, React mimo); test hlídá ≤ 9 000 B. Shell a remoty ho musí sdílet
  jako singleton Module Federation, jinak remote nedostane hodnoty načtené shellem.
- **Neznámý příznak** v kódu (typy ho nepustí, ale řetězec z venku ano) vrátí výchozí hodnotu volajícího
  (`false`) a zapíše varování (`event.dataset: mish.flags`, `mish.flag`, `error.code: FLAG_NOT_FOUND`).

## Pravidla

- Jméno: malá písmena, číslice a pomlčky, volitelně s prefixem modulu a tečkou (`models.conversion`).
- Příznak má vlastníka (issue) a podmínku odstranění. Po splnění se odstraní příznak, větev pro vypnutý stav i
  řádek v tabulce výše (PR-02).
- Hodnota s `web: true` je veřejná. Do příznaku nepatří tajemství ani nic, co prozradí nehotovou funkci víc než
  její zapnutí.
- Přepnutí příznaku = změna `FEATURE_FLAGS` a restart (nové vydání nebo nasazení). Přepnutí bez nasazení a
  cílení na skupinu jsou spouštěč R22 (provider nad Mongem, #103).
