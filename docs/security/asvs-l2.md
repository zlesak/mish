# OWASP ASVS L2 – checklist v1

- **Stav:** první verze, 2026-11-28 (#94, M1); aktualizace M2 2026-11-30 (M2-14: V5 a V12 podle nahrávání, obsahu,
  importu a převodu z M2-4, M2-5, M2-11, M2-12); aktualizace M3 2026-12-01 (M3-12: V4 pro kvízy a výsledky, nová
  kapitola V11 business logika – limity, časování, souběh pokusu); aktualizace v1.1 2026-12-02 (V11-11: řádky „(v1.1)“
  pro obrázky kapitol, skupiny a kód pro zápis, data v prohlížeči a starší soubory modelu; hrozby T-B7-07…11, T-B9-*,
  T-B10-*, T-B4-12 v [analýze](threat-model.md#v11--obrázky-skupiny-data-v-prohlížeči-a-starší-soubory-modelu)); aktualizace fáze 3 2026-12-11 (AN-10: řádky „(fáze 3)“ ve V4 a V8
  pro analytiku učení, hrozby T-B11-* a T-AN-R* v [analýze](threat-model.md#b11--učební-události-prohlížeč--příjem-outbox--analytics-export));
  aktualizace Po v1 2026-12-14 (PV-15: řádky „(Po v1)“ ve V4, V5, V8, V11 a V12 pro kurzy, filtr výsledků, historii
  a import kapitoly, úryvky hledání, heatmapu, trvalá id oblastí a orientaci modelu; hrozby T-B9-06…09, T-B4-13, T-B4-14,
  T-B3-11, T-B7-12…14, T-B11-12, T-B11-13 a T-PV1-R* v [analýze](threat-model.md#po-v1--kurzy-historie-kapitoly-úryvky-heatmapa-oblasti-a-orientace)).
  Cílová úroveň **ASVS 4.0.3, Level 2**.
- **Rozsah:** kapitoly V1–V5, V7–V9, V11–V14 (požadavky úrovně L1 a L2; L3 jen kde je zmíněno).
  V6 (uložená kryptografie) a V10 (škodlivý kód) doplní #94 v dalším kroku před penetračním testem (M5).
- **Navazuje na:** [analýza hrozeb](threat-model.md) (ID `T-…`), [ADR 0004](../adr/0004-nastroje-platformy-v1.md),
  [matice oprávnění](permissions.yaml), [katalog](../domain-rules.md), [vývojové zásady](../development-guidelines.md).

## Jak číst

Každý řádek je požadavek ASVS (číslo podle 4.0.3, text zkrácený), **jak ho splňuje návrh v1**,
issue, ve kterém se splnění implementuje a ověří, a stav:

- `splněno` – je v repu a ověřené (např. nastavení realmu);
- `návrh` – návrh v1 požadavek splňuje, implementace a test v uvedeném issue;
- `v řešení` – implementace právě vzniká v rozpracované položce M1;
- `mezera` – návrh ho zatím nesplňuje, issue ho má vyřešit;
- `odchylka` – vědomě nesplněno ve v1, s důvodem a spouštěčem;
- `N/A` – v systému neexistuje (s důvodem).

Hlavní rysy návrhu, na které řádky odkazují: přihlášení jen přes Keycloak (OIDC, PKCE), app je
bezstavová a ověřuje bearer JWT, tokeny jsou v prohlížeči jen v paměti a posílají se vždy
v hlavičce (R16), app nemá vlastní cookies ani session, oprávnění podle matice s pořadím kontrol
AUTH-021.

Proč 4.0.3 a ne 5.0: #94 i plán M1 cílí na 4.0 L2 a nástroje (testovací příručky, mapování na
CWE) jsou pro ni ustálené. **Spouštěč přechodu na 5.0:** příprava penetračního testu (M5), nebo
požadavek univerzity / auditora na 5.0.

## V1 Architektura, návrh a modelování hrozeb

| # | Požadavek (zkráceně) | Jak splněno | Issue | Stav |
|---|---|---|---|---|
| 1.1.1 | Bezpečný vývojový cyklus pokrývá bezpečnost ve všech fázích | Vývojové zásady (review, CI kontroly, TDD), ADR, tento checklist a analýza hrozeb | #123, #94 | návrh |
| 1.1.2 | Modelování hrozeb pro každou změnu návrhu | [Analýza hrozeb](threat-model.md) s pravidly aktualizace; šablona PR se ptá na změnu hranice důvěry | #94, #13 | návrh |
| 1.1.3 | Uživatelské příběhy mají bezpečnostní omezení | Pravidla katalogu AUTH/CRS a buňky matice jsou akceptační kritéria řezů | #111, řezy | návrh |
| 1.1.4 | Zdokumentované hranice důvěry a toky dat | [Analýza hrozeb](threat-model.md#systém-a-hranice-důvěry), B1–B8 | #94 | splněno |
| 1.1.5 | Definovaná a bezpečnostně zhodnocená vysokoúrovňová architektura | [ADR 0001](../adr/0001-stack-v1.md), [0002](../adr/0002-hosting.md), [0004](../adr/0004-nastroje-platformy-v1.md) | #5 | splněno |
| 1.1.6 | Centralizované, prověřené bezpečnostní kontroly | `@mish/service-kit`: ověření JWT, matice, `checkOrder`, validace, audit na jednom místě | #17 | návrh |
| 1.1.7 | Checklist bezpečného kódování dostupný vývojářům | Vývojové zásady (KD-*, VO-04) + tento checklist; šablona PR | #123, #13 | návrh |
| 1.2.1 | Komponenty běží pod samostatnými účty s nejmenšími oprávněními | Kontejnery bez roota, read-only FS, `cap_drop` (T-X-02); uživatel Monga jen `readWrite` na DB MISH | #14 | návrh |
| 1.2.2 | Komunikace mezi komponentami je autentizovaná | Mongo SCRAM, app → Keycloak jen veřejné JWKS; nginx → app a app → clamd bez autentizace ve vnitřní síti compose (bez publikovaných portů) | #14 | odchylka: jeden VM a izolovaná síť compose; otevřít při oddělení komponent na více strojů |
| 1.2.3 | Jeden prověřený mechanismus autentizace | Jen Keycloak (OIDC); app nemá vlastní přihlášení | #21, #17 | návrh |
| 1.2.4 | Všechny cesty autentizace stejně silné | Jediná cesta (Keycloak); `mish-e2e` s direct grant jen v testovacím realmu (T-B5-05) | #100 | mezera |
| 1.4.1 | Řízení přístupu vynucují důvěryhodné body (server) | Server rozhoduje vždy (AUTH-012), UI jen skrývá | #17 | návrh |
| 1.4.4 | Jeden prověřený mechanismus řízení přístupu | Matice `permissions.yaml` čtená v `@mish/service-kit` pro všechny moduly | #17, #111 | návrh |
| 1.4.5 | Řízení přístupu podle atributů a vlastností (ne jen rolí) | Podmínky matice (`owner`, `access-grant`, `course-teacher`, …) nad objektem | #111, #17 | návrh |
| 1.5.1 | Definované požadavky na vstupy a výstupy podle typu a citlivosti dat | OpenAPI kontrakty + zod; `Problem` bez textu pro uživatele | #8, #17 | návrh |
| 1.5.2 | Žádná serializace objektů s nedůvěryhodným klientem | Jen JSON s validací schématem; žádná nativní serializace | #17 | návrh |
| 1.5.3 | Validace vstupu na důvěryhodné vrstvě | zod na hranici HTTP v app (KD-03), ne jen ve formuláři | #17 | návrh |
| 1.5.4 | Kódování výstupu blízko interpretu | React escapuje text; obsah kapitol jako komponenty z bloků (VO-04) | #18, #25 | návrh |
| 1.6.1 | Politika správy klíčů | Klíče podpisu tokenů spravuje Keycloak (rotace v realmu); klíče záloh (age, soukromý jen u správců mimo VM) a sops/age pro tajemství VM v [runbooku záloh](../runbooks/backup-restore.md) (W15) | #94, #93 | splněno (popis), M4 (soubory sops na VM) |
| 1.6.2 | Klíče chráněné (vault, API) | Tajemství na VM šifrovaná sops + age, předaná jako soubory (T-X-01) | #94, #100 | návrh |
| 1.6.3 | Klíče a hesla jdou vyměnit | Rotace hesel Monga, klienta a klíčů realmu bez změny kódu (12-factor, KD-05) | #94 | návrh |
| 1.6.4 | Tajemství na klientovi se nepovažují za bezpečná | `mish-spa` je veřejný klient bez tajemství; v buildu frontendu žádné klíče | #21 | návrh |
| 1.7.1 | Jednotný formát logů | ECS ve všech částech (AUD-003, R9, R23) | #17 | návrh |
| 1.7.2 | Logy bezpečně přenášené na vzdálený systém | Odesílání mimo VM (#96); v M1 jen lokálně | #96 | mezera (M4) |
| 1.8.1 | Citlivá data identifikovaná a klasifikovaná | Osobní údaje: výsledky, `sub`, jméno, členství ve skupinách (#110) | #110 | mezera (M4) |
| 1.8.2 | Úrovně ochrany podle klasifikace | Podle #110; výsledky jen vlastník a učitel kurzu (AUTH-014) | #110 | mezera (M4) |
| 1.9.1 | Šifrovaná komunikace mezi komponentami | TLS jen na B1; vnitřní síť compose nešifrovaná | #14 | odchylka: jako 1.2.2 |
| 1.9.2 | Ověření pravosti obou stran | Jako 1.9.1 | #14 | odchylka: jako 1.2.2 |
| 1.10.1 | Správa zdrojového kódu s kontrolou změn | GitHub, PR s review a zelenou CI (PR-03); pravidla větve `main` | #13 | návrh |
| 1.11.1 | Moduly zdokumentované podle obchodních a bezpečnostních funkcí | ADR 0001 moduly, [glosář](../glossary.md), matice podle objektů | #5 | splněno |
| 1.11.2 | Toky s vysokou hodnotou jsou bezpečné vůči souběhu | Pokus kvízu idempotentní (ASM-001, AS-04), podmíněný zápis s `version`, transakce outboxu | #17, #27 | návrh |
| 1.12.2 | Nahrané soubory se servírují jako `octet-stream`/`attachment` nebo z jiné domény | `Content-Disposition: attachment` (FILE-016–018), `nosniff` | #23, #14 | návrh |
| 1.14.1 | Oddělení komponent různé důvěry (síť) | Vnitřní síť compose, jen nginx venku (T-B2-01) | #14 | návrh |
| 1.14.2 | Podepsané / ověřené nasazování binárek | Image z CI s digestem, release skript nasazuje podle digestu | #101 | návrh |
| 1.14.3 | Build upozorní na zastaralé a zranitelné komponenty | Skenování závislostí a image v CI | #13, #94 | návrh |
| 1.14.4 | Build automaticky ověří bezpečné nasazení | Release skript s kontrolami (hlavičky, realm bez e2e klienta, T-B5-05) | #101 | návrh |
| 1.14.5 | Nasazení v izolaci (kontejnery, síť) | docker compose, vnitřní síť | #14 | návrh |
| 1.14.6 | Žádné zastaralé klientské technologie (Flash, applety, …) | Nepoužívají se | – | N/A |

## V2 Autentizace

Přihlášení, hesla a obnova hesla jsou ve v1 funkce **Keycloaku** (lokální účty realmu `mish`),
od M4 případně přes univerzitní IdP (#100), kde je převezme univerzita. App hesla nevidí.

| # | Požadavek (zkráceně) | Jak splněno | Issue | Stav |
|---|---|---|---|---|
| 2.1.1 | Heslo aspoň 12 znaků | Politika hesel realmu `length(12)` – v `realm-mish.json` zatím `passwordPolicy` není | #94, #100 | mezera |
| 2.1.2 | Heslo až 64+ znaků | Keycloak dovoluje; politika `maxLength(128)` | #94 | návrh |
| 2.1.3 | Heslo se nezkracuje | Keycloak nezkracuje | – | splněno |
| 2.1.4 | Libovolné tisknutelné znaky včetně Unicode | Keycloak dovoluje | – | splněno |
| 2.1.5 | Uživatel může změnit heslo | Konzole účtu Keycloaku (odkaz z profilu #62) | #62 | návrh |
| 2.1.6 | Změna vyžaduje současné i nové heslo | Keycloak (konzole účtu) | – | splněno |
| 2.1.7 | Kontrola proti uniklým heslům | Politika `passwordBlacklist` se seznamem uniklých hesel | #94 | mezera |
| 2.1.8 | Měřič síly hesla | Šablona přihlašovací stránky Keycloaku (téma) | #94 | mezera |
| 2.1.9 | Žádná pravidla složení hesla | Politika bez `upperCase`/`digits`/`specialChars` | #94 | návrh |
| 2.1.10 | Žádná periodická změna hesla | Politika bez `forceExpiredPasswordChange` | #94 | návrh |
| 2.1.11 | Vkládání a správci hesel povoleni | Výchozí stránka Keycloaku | – | splněno |
| 2.1.12 | Možnost zobrazit zadávané heslo | Výchozí téma Keycloaku 26 má přepínač | – | splněno |
| 2.2.1 | Ochrana proti automatizovaným útokům | `bruteForceProtected: true` v realmu (statický test); `limit_req` na přihlášení v nginx dimenzovaný na třídu za NAT, ověřený proti běžícímu nginx (T-B5-03, W15) | #14, #94 | splněno |
| 2.2.2 | Slabé autentizátory (SMS, e-mail) jen jako druhý faktor | Nepoužívají se | – | N/A |
| 2.2.3 | Upozornění po změně přihlašovacích údajů | E-mail Keycloaku při změně hesla / OTP (SMTP realmu) | #100 | mezera |
| 2.3.1 | Počáteční hesla náhodná, krátká platnost | Účty zakládá správce s „Update Password“ při prvním přihlášení | #100 | návrh |
| 2.3.2 | Podpora uživatelských autentizátorů (FIDO, U2F) | WebAuthn v Keycloaku jako volitelný druhý faktor | #94 | mezera |
| 2.3.3 | Pokyny k obnově časově omezených autentizátorů | Netýká se (bez certifikátů a hardwarových tokenů s expirací) | – | N/A |
| 2.4.1–2.4.4 | Hesla uložená solenou jednosměrnou funkcí (PBKDF2 ≥ 100 000 iterací / bcrypt / Argon2) | Keycloak 26 (výchozí `pbkdf2-sha512`, 210 000 iterací) | – | splněno |
| 2.4.5 | Další iterace s tajnou solí (pepper) | Keycloak nepodporuje bez rozšíření | – | odchylka: přijato, hashování podle výchozího nastavení Keycloaku; otevřít s univerzitním IdP |
| 2.5.1 | Aktivační / obnovovací tajemství se neposílá v otevřeném textu | Odkaz pro obnovu hesla s jednorázovým tokenem (Keycloak) | #100 | návrh |
| 2.5.2 | Žádné nápovědy k heslům a bezpečnostní otázky | Keycloak je nemá | – | splněno |
| 2.5.3 | Obnova neprozradí současné heslo | Keycloak | – | splněno |
| 2.5.4 | Žádné sdílené a výchozí účty | Správce master realmu s náhodným heslem z tajemství; žádný `admin/admin` na stagingu ani produkci | #100, #14 | návrh |
| 2.5.5 | Upozornění při změně faktoru | Jako 2.2.3 | #100 | mezera |
| 2.5.6 | Bezpečná obnova zapomenutého hesla | „Zapomenuté heslo“ v Keycloaku s e-mailem (vyžaduje SMTP) | #100 | mezera |
| 2.5.7 | Ztráta OTP: ověření identity jako při registraci | Reset OTP jen správcem po ověření totožnosti (runbook) | #94 | mezera |
| 2.6.1–2.6.3 | Jednorázové kódy (lookup secrets) | Nepoužívají se | – | N/A |
| 2.7.1–2.7.4 | Ověření mimo kanál (SMS, push) | Nepoužívá se | – | N/A |
| 2.8.1–2.8.6 | Jednorázová hesla (TOTP) | Keycloak OTP (TOTP, 30 s, jednorázové použití) – povinné pro správce (T-B5-06) | #94 | mezera (vynucení pro správce) |
| 2.9.1–2.9.3 | Kryptografické autentizátory | Jen WebAuthn v Keycloaku, pokud se zapne (2.3.2) | #94 | N/A ve v1 |
| 2.10.1 | Tajemství mezi službami nejsou neměnná hesla | Komponenty bez vzájemné autentizace kromě Monga (heslo z tajemství, rotace) | #14 | odchylka: jako 1.2.2 |
| 2.10.2 | Servisní hesla nejsou výchozí | Hesla Monga, PostgreSQL a správce Keycloaku generovaná při přípravě prostředí | #14, #100 | návrh |
| 2.10.3 | Servisní hesla chráněná | sops + age, soubory s právy jen pro kontejner (T-X-01) | #94 | návrh |
| 2.10.4 | Hesla a klíče nejsou ve zdrojovém kódu | Skener tajemství v CI; lokální hodnoty jen v `.env.example` bez skutečných tajemství | #13 | návrh |

## V3 Správa relací

App nemá vlastní session (bezstavové JWT). Relaci drží Keycloak (SSO cookie na jeho cestě) a
`@mish/auth` (tokeny v paměti).

| # | Požadavek (zkráceně) | Jak splněno | Issue | Stav |
|---|---|---|---|---|
| 3.1.1 | Token relace nikdy v URL | Tokeny jen v hlavičce `Authorization`, i pro soubory a SSE (R16); autorizační kód jen v přesměrování s PKCE | #21, #20 | návrh |
| 3.2.1 | Nový token při přihlášení | Keycloak vydá nové tokeny a session při každém přihlášení | – | splněno |
| 3.2.2 | Token relace má aspoň 64 bitů entropie | Podepsané JWT a SSO cookie Keycloaku | – | splněno |
| 3.2.3 | Token v prohlížeči uložený bezpečně | Jen v paměti `@mish/auth`, ne `localStorage`/`sessionStorage` (R16) | #21 | návrh |
| 3.2.4 | Token generovaný schváleným algoritmem | Keycloak (RS256) | – | splněno |
| 3.3.1 | Odhlášení zneplatní relaci | Odhlášení přes end-session Keycloaku (`id_token_hint`), zahození tokenů v paměti; access token dožije do `exp` (max. 5 min) | #21 | návrh |
| 3.3.2 | Opětovné přihlášení po 12 h nebo 30 min nečinnosti | `ssoSessionIdleTimeout: 1800`, `ssoSessionMaxLifespan: 36000` (10 h) | – | splněno |
| 3.3.3 | Po změně hesla možnost ukončit ostatní relace | Konzole účtu Keycloaku („Odhlásit všude“) | #62 | návrh |
| 3.3.4 | Uživatel vidí aktivní relace a může je ukončit | Konzole účtu Keycloaku (zařízení) | #62 | návrh |
| 3.4.1–3.4.5 | Cookies relace `Secure`, `HttpOnly`, `SameSite`, prefix `__Host-`, `path` | App cookies nemá; cookies Keycloaku (`KEYCLOAK_SESSION`, `AUTH_SESSION_ID`) nastavuje Keycloak s `Secure` a `SameSite=None` za HTTPS (`sslRequired`) | #14 | návrh (ověřit hlavičky za nginx) |
| 3.5.1 | Uživatel může odvolat OAuth souhlasy | Konzole účtu Keycloaku (aplikace) | – | splněno |
| 3.5.2 | Tokeny relace místo statických API klíčů | Jen tokeny z OIDC, žádné API klíče | – | splněno |
| 3.5.3 | Bezstavové tokeny podepsané a chráněné proti známým útokům | Ověření podpisu, `iss`, `aud`, `exp`, zákaz `alg: none` (T-B5-02) | #17 | návrh |
| 3.7.1 | Před citlivou akcí platná relace nebo nové ověření | Každý požadavek nese platný token; citlivé akce (změna vlastníka, výmaz dat) jen správce s OTP | #17, #113, #110 | návrh |

## V4 Řízení přístupu

| # | Požadavek (zkráceně) | Jak splněno | Issue | Stav |
|---|---|---|---|---|
| 4.1.1 | Řízení přístupu na důvěryhodné vrstvě (server) | `checkOrder` v app (AUTH-021); UI jen skrývá | #17 | návrh |
| 4.1.2 | Uživatel nemůže měnit atributy, podle kterých se rozhoduje | Role jen z podepsaného tokenu (AUTH-001); `ownerId`, `creatorId`, `version` nastavuje server, klient zapisuje jen `*Input` | #17, #8 | návrh |
| 4.1.2 (M3) | … i u kvízů: student neurčí, co dostane | Otázky jen přes pokus ve studentském tvaru, `getQuiz` 403 pro studenta (QZ-038), klíč jen vlastník a správce (AUTH-013, Q16); pole klíče se ve výsledku objeví jen podle R47 – rozhoduje server, ne parametr klienta | M3-4, M3-5 | splněno (e2e `quiz-security.spec.ts` S1) |
| 4.1.3 | Nejmenší oprávnění | Matice s výchozím `deny` (chybějící role, `undecided`) | #111, #17 | návrh |
| 4.1.3 (M3) | Nejmenší oprávnění u výsledků | Učitel vidí výsledky jen kvízů, které právě vlastní (R49); správce jen čte; `conversionWarning` modelu dostane jen učitel a správce (M3-12, i v API) | M3-5, M3-12 | splněno |
| 4.1.3 (v1.1) | Nejmenší oprávnění u skupin a hledání studentů | Učitel jen své skupiny, cizí `404` (Q14 B, CRS-019); hledání studentů samostatná operace jen pro učitele a správce, ≥ 3 znaky, ≤ 20, bez e-mailu a rolí (AUTH-026); postup čtení jen vlastní (CH-032) | V11-4, V11-7 | splněno (generované buňky, `courses.test.ts`, `users.test.ts`) |
| 4.1.3 (fáze 3) | Nejmenší oprávnění u analytiky učení | Učitel jen agregace svých kvízů, kapitol a modelů (`quiz-owner`, `owner`; AN-025, AN-027, AN-028), student jen sebe (identita z tokenu, AN-030), export jen správce (AN-060); jednotlivé záznamy nevidí nikdo v UI | AN-4…AN-6, AN-9 | splněno (generované buňky matice, exit-an: `dana` 403, `alice` export 403) |
| 4.1.3 (Po v1) | Nejmenší oprávnění u kurzů, historie, heatmapy a filtrů výsledků | Kurzy vidí učitel všechny (Q10 A), student jen publikované s čitelnou kapitolou (CRS-006); spoluvlastníky mění jen vlastník kurzu, posledního odebrat nejde (Q15); zpřístupnění kurzu se rozepíše jen na kapitoly vlastníků kurzu (Q13 ne, T-B9-06); historie a obnova kapitoly jen vlastník a správce (ne Q10 A, CH-044); heatmapa jen vlastník modelu a správce (AN-066); filtr výsledků jen zužuje `quiz-owner` (akce mimo operace, ASM-067), filtr kurzu jen vlastník kurzu, „studium a výsledek“ bez filtru (T-B9-08); `searchTeachers` jen `{id, name, login}` | PV-1, PV-3, PV-5, PV-9, PV-13 | splněno (`matrix-pv1.test.ts`, generované buňky v `course-ops.test.ts`, `users.test.ts`, `result-filters.test.ts`, `heatmap.test.ts`; `versions.test.ts` „dana (another teacher) → 403 on alice’s history, version and restore; …“); zbytek T-PV1-R5 |
| 4.1.3 (ADR 0010) | Nejmenší oprávnění u spolupráce na kapitolách | Spolupracovníky kapitoly spravuje jen vlastník a správce (`chapter.manage-collaborators`, T-B9-10), jen se známým učitelem a jen s právem `share`; zpřístupnění kurzu dosáhne jen na kapitoly, které jeho zakladatel vlastní nebo sdílí (R100, T-B9-06), do kurzu jen vlastní nebo sdílená kapitola (`CHAPTER_NOT_SHARED`); odebrání práva přepočítá zděděná zpřístupnění v transakci (T-B9-11); seznam spolupracovníků nevidí nikdo jiný (T-B9-12; spoluautor jen ke čtení, O6); audit AUD-012. Krok 2: spoluautor (`edit`) jen obsah, import do kapitoly, historii a obnovu přes akce s podmínkou `chapter-editor`, bez publikování, mazání, změny vlastníka, správy spolupracovníků, přímých zpřístupnění, dosahu a výsledků (O1, O2, O4); právo se rozhoduje znovu v transakci zápisu (T-B7-15); kdo verzi uložil, nese `savedBy` a audit | #393, #394 | splněno (`matrix-0010.test.ts`, `chapter-collaborators.test.ts`, `chapter-coauthors.test.ts`, `course-grants.test.ts`, `course-grants.race.test.ts`, generované buňky a „T-B7-15“ v `chapters.test.ts`, `import-target.test.ts`); zbytky T-SPK-R1, T-SPK-R2, T-SPK-R3 |
| 4.1.5 | Bezpečné selhání (i při výjimce) | Výjimka v kontrole = zamítnutí, ne povolení; test pro každou buňku včetně `deny` | #17 | návrh |
| 4.2.1 | Ochrana proti IDOR | Každá operace s ID načte objekt a ověří podmínku matice; soubor proti stromu modelu (FILE-019); D7 404 | #17, #23 | návrh |
| 4.2.1 (M3) | IDOR u pokusů a výsledků | Cizí pokus `404` (ASM-017); výsledek čte student, aktuální vlastník kvízu (projekce s náhrobkem) a správce s auditem, jiný učitel `403` (ASM-055); generované buňky matice | M3-5 | splněno (buňky matice, e2e S6 bart i dana) |
| 4.2.1 (v1.1) | IDOR u obrázků, skupin a starších souborů modelu | Obrázek jen přes kapitolu, kterou volající smí číst (FILE-026, uložení ověří každé `imageId`, CH-033); cizí skupina neexistuje (CRS-019); starší soubor modelu jen pro snímek pokusu/výsledku nebo učitele/správce (FILE-028); vše `404` + audit `denied` | V11-5, V11-7, V11-9 | splněno (e2e `chapter-images.spec.ts`, `models-impact.spec.ts`, exit-v11) |
| 4.2.1 (v1.1, přístup přes skupinu) | Odebraný člen ztratí přístup hned | Členství se čte při každém požadavku; detail, výpis, obrázky a postup ze stejné definice (`access.ts`, CRS-016); smazání skupiny odebere granty (`GroupDeleted`, CRS-020) | V11-7 | splněno (exit-v11: odebraný člen hned `404`; Done-list mutant „skupina bez kontroly v detailu“) |
| 4.2.1 (fáze 3) | IDOR u učebních událostí a exportu | Příjem bere identitu jen z tokenu, pseudonym v těle = `400` (AN-040), objekt musí být čitelný volajícím (AN-044); „Moje studium“ ignoruje id uživatele i pseudonym v dotazu (AN-030); soubor exportu stáhne jen iniciátor, jiný správce `403` (AN-063) | AN-6, AN-7, AN-9 | splněno (`ingest.test.ts`, `me.test.ts`, `export.test.ts`, e2e `analytics-export.spec.ts`) |
| 4.2.1 (Po v1) | IDOR u kurzů, verzí kapitoly, importu, úryvků a heatmapy | Cizí skupina ve filtru `404` dřív, než se čtou členové (Q14 B), cizí kurz `403`; verze se hledá jen v rámci své kapitoly; import s cílem rozhoduje služba z matice (cizí kapitola `403` i se starou verzí, bez `currentVersion`); úryvky jen pro kapitoly, které prošly filtrem přístupu (SRC-024); textura mimo model `404`; `chapterId` nečitelné kapitoly výpis kurzů nezúží; odmítnutí auditovaná (AUD-005) | PV-3, PV-5, PV-9, PV-11, PV-12, PV-13 | splněno (`result-filters.test.ts`, `versions.test.ts` „a version is looked up within its own chapter; …“, `import-target.test.ts`, `search.test.ts` „SRC-024: …“, `heatmap.test.ts` „an unknown model is 404; an unknown texture of the owner’s model 404; a malformed textureId 400“) |
| 4.2.1 (Po v1, přístup přes kurz) | Zděděné zpřístupnění zmizí se zrušením, smazáním kurzu, odchodem kapitoly a se smazáním skupiny | Konzument s verzí událostí, náhrobkem, pamětí zrušených zpřístupnění a deduplikací; úplný přepočet; souběh se změnou vlastníka kapitoly skončí konfliktem (`courseSync`, strážný dokument skupiny), ne trvalým zpřístupněním (CRS-027…029, T-B9-07) | PV-3 | splněno (`course-grants.test.ts` „S2: grant course ‖ delete course, 10 rounds, …“, `course-grants.race.test.ts`) |
| 4.2.2 | Ochrana proti CSRF | Autentizace jen hlavičkou `Authorization` (prohlížeč ji sám nepřidá), žádné cookies v app; CORS bez cizích originů | #17, #14 | návrh |
| 4.3.1 | Administrační rozhraní s vícefaktorovým ověřením | Administrační centrum v app se ruší (#28); konzole Keycloaku blokovaná na bráně (W2, #14), účty `MISH-spravci` s OTP (T-B5-06) | #94, #14 | mezera (OTP); konzole v řešení |
| 4.3.2 | Výpis adresářů vypnutý, metadata (`.git`, `.DS_Store`) nedostupná | nginx bez `autoindex`, adresář vydání obsahuje jen výstup buildu | #14, #101 | návrh |
| 4.3.3 | Dodatečné ověření u citlivých akcí / oddělení povinností | Změna vlastníka a výmaz osobních dat jen `admin` (matice), audit; oddělení povinností ve v1 není (jeden správce) | #113, #110 | odchylka: jeden správce (bus factor, R-01); otevřít s druhým správcem |

## V5 Validace, sanitizace a kódování

| # | Požadavek (zkráceně) | Jak splněno | Issue | Stav |
|---|---|---|---|---|
| 5.1.1 | Ochrana proti HTTP parameter pollution | zod schéma parametrů dotazu odmítne opakovaný skalární parametr (`400`) | #17 | návrh |
| 5.1.2 | Ochrana proti mass assignment | Oddělená schémata `*Input` / `*Update` bez serverových polí; zod `strict` | #17, #8 | návrh |
| 5.1.3 | Validace vstupu pozitivní (allow list) | zod schémata z kontraktů, `enum` pro řazení (rozhodnutí 8 v kontraktech) | #17 | návrh |
| 5.1.4 | Strukturovaná data silně typovaná a ověřená schématem | OpenAPI + zod (DS-03, KD-03); ID `^[A-Za-z0-9_-]+$` | #17, #21 | návrh |
| 5.1.4 (Po v1) | Orientace modelu, cíl importu, parametry hledání a heatmapy | `orientation` jen `{front, up}` z enumu `±x/±y/±z` (`strictObject`, kontrakt `additionalProperties: false`, jinak `400`), kolmost `422 ORIENTATION_NOT_PERPENDICULAR` (MOD-034); cíl importu všechna tři pole nebo žádné (`400 IMPORT_TARGET_INCOMPLETE`), pole za souborem se nepočítají; `limit` hledání 1–50; `areaMapping` ≤ 1000 ověřené synchronně (`422 AREA_MAPPING_INVALID`); plánovaný `context`/`quizId` heatmapy `400 PLANNED`; validace vždy až po autorizaci (AUTH-021) | PV-6, PV-9, PV-11, PV-12, PV-14 | splněno (`models.test.ts` „a value outside the enum, a missing axis or an extra property is 400 REQUEST_INVALID“, „axes that are not perpendicular are 422 …“; `import-target.test.ts` „inconsistent fields → 400 IMPORT_TARGET_INCOMPLETE; a bad mode or version → 400“; `search.test.ts` „SRC-025: …“) |
| 5.1.5 | Přesměrování jen na povolené cíle | `post_logout_redirect_uri` a `redirect_uri` jen z realmu; aplikace nepřesměrovává podle parametru (návrat po přihlášení jen na relativní cestu) | #21, #100 | návrh |
| 5.2.1 | HTML z WYSIWYG sanitizované | Bloky JSON (Editor.js/Tiptap, M2-10); inline HTML se při uložení i importu parsuje do stromu povolených uzlů a znovu serializuje (`parseContent`, `@mish/content`), renderer staví React prvky bez `dangerouslySetInnerHTML` (VO-04); korpus 70 škodlivých vzorků s mutanty (T-B7-01) | #25, #49, M2-2, M2-5 | splněno |
| 5.2.1 (v1.1) | Vložený obsah z Wordu/webu, interní odkazy | Čistič vložení v prohlížeči zjednoduší HTML na bloky editoru, server dál ukládá jen výstup `parseContent` (T-B7-10); interní odkaz je relativní cesta přes `safeHref`, odkaz bez schématu na jiný server (`//`, `/\`, `\\`, `\/`) se zahodí a text zůstane, stejně v editoru, při uložení i importu (CH-034, CH-035, #373) | V11-6, #373 | splněno |
| 5.2.1 (Po v1) | Import do existující kapitoly a obnova verze sanitizované jako uložení | Import i obnova zapisují stejnou cestou jako `updateChapter` (`prepareChapter` → `parseContent`, CH-*, `CONTENT_INVALID`), takže verze ani archiv neobejdou whitelist (T-B7-01, T-B7-03, T-B7-14) | PV-12, PV-13 | splněno (`versions.test.ts` „mutant (restore bypasses validation): …“, `import-target.test.ts` CH-040/CH-041) |
| 5.2.2 | Nestrukturovaná data sanitizovaná | Texty se ukládají doslova a kódují při výstupu (React) | #17, #18 | návrh |
| 5.2.3 | Ochrana proti SMTP/IMAP injection | App e-maily neposílá (jen Keycloak) | – | N/A |
| 5.2.4 | Žádné `eval()` a dynamický kód | CSP bez `unsafe-eval`; ESLint `no-eval`, `no-new-func` | #13, #14 | návrh |
| 5.2.5 | Ochrana proti template injection | Šablony se na serveru nevykreslují (VO-06) | – | N/A |
| 5.2.6 | Ochrana proti SSRF | App nevolá URL ze vstupu: import z Moodlu (M2-11) obrázek z cizího serveru nestahuje (`EXTERNAL_IMAGE`), odkazy dovnitř archivu zůstanou textem; převod GLB s jakoukoli URI odmítne (T-B4-11) | #115, M2-11, M2-12 | splněno |
| 5.2.7 | SVG se skripty sanitizované nebo zakázané | SVG jako textura nebo model odmítnuto (typ podle obsahu, T-B4-05); SVG v kapitole jen kanonický výstup whitelistu `sanitizeSvg` (bez `script`, `on*`, `use`, `foreignObject`, externích `href`), vykreslené jen přes `<img>` (T-B7-02, T-B7-03, 22 škodlivých SVG v testech); zbytek T-M2-R8 | #115, M2-11 | splněno |
| 5.2.7 (v1.1) | SVG obrázky kapitol | Nahrání jen PNG/JPEG/WebP; SVG jen z importu přes `sanitizeSvg`, servírované `attachment` + CSP `sandbox` + `nosniff` (T-B7-08) | V11-5 | splněno |
| 5.2.8 | Markdown, CSS, výrazové jazyky sanitizované | CSV oblastí se parsuje jako data (FILE), ne jako výraz; žádný Markdown z uživatele ve v1 | #43 | návrh |
| 5.3.1 | Kódování výstupu podle interpretu | React (HTML), JSON serializace, `Content-Disposition` RFC 5987 (FILE-017) | #18, #23 | návrh |
| 5.3.2 | Kódování zachová znakovou sadu | UTF-8 všude, `charset` v `Content-Type` | #14, #17 | návrh |
| 5.3.3 | Kontextové escapování proti XSS | React + CSP (T-B1-02) | #18, #14 | návrh |
| 5.3.3 (Po v1) | Úryvky hledání bez XSS | Úryvek je prostý text, zvýraznění jsou offsety, ne HTML (SRC-023, T-B7-13); od #462 je front end nevykresluje (výpis kapitol nemá zobrazení s úryvky), API `searchChapters` je vrací dál | PV-11, #462 | splněno (`snippets.test.ts`; do #462 `SearchResults.test.tsx` „S8: snippet text with markup is shown as text — no element is created from it“) |
| 5.3.4 | Parametrizované dotazy | Mongo driver s typovanými filtry, žádné skládání dotazu z řetězce (T-B3-01) | #17 | návrh |
| 5.3.5 | Kódování tam, kde parametrizace není | Doslovné hledání: escapovaný regex (SRC) | #17, #24 | návrh |
| 5.3.6 | Ochrana proti JSON injection | JSON jen přes serializátor | #17 | návrh |
| 5.3.7 | Ochrana proti LDAP injection | LDAP se nepoužívá (případná federace řeší Keycloak) | – | N/A |
| 5.3.8 | Ochrana proti OS command injection | App nespouští příkazy; výpočet textur a převod modelu v JS/wasm knihovnách (převod ve `worker_threads` bez prostředí, T-B4-10/11), clamd přes socket | #17, #23, M2-12 | splněno |
| 5.3.9 | Ochrana proti LFI/RFI | Soubory jen v GridFS podle ID, název souboru není cesta (T-B4-05) | #23 | návrh |
| 5.3.10 | Ochrana proti XPath/XML injection | XML zpracovává jen import z Moodlu (M2-11): `imsmanifest.xml` čte saxes jako proud bez XPath a bez DTD, SVG vlastní omezená čtečka (T-B7-03, T-B7-06) | #115, M2-11 | splněno |
| 5.4.1–5.4.3 | Paměťová bezpečnost, formátovací řetězce, přetečení celých čísel | TypeScript / Node (paměťově bezpečné); velikosti a počty validované schématem | – | N/A (jazyk) |
| 5.5.1 | Serializované objekty s kontrolou integrity | Nepoužívá se nativní serializace | – | N/A |
| 5.5.2 | XML parser bez XXE | Manifest i SVG: `<!DOCTYPE`, `<!ENTITY` a instrukce zpracování soubor odmítnou, jen 5 entit XML; billion laughs a hluboké vnoření v testech (T-B7-03) | #115, M2-11 | splněno |
| 5.5.3 | Deserializace nedůvěryhodných dat bezpečná | Jen `JSON.parse` + zod; polymorfní typy přes diskriminátor `_class` s allow listem | #17 | návrh |
| 5.5.4 | Prohlížeč parsuje JSON bezpečně | `JSON.parse` / `fetch().json()`, žádné `eval` | #21 | návrh |

## V7 Chyby a logování

| # | Požadavek (zkráceně) | Jak splněno | Issue | Stav |
|---|---|---|---|---|
| 7.1.1 | V logu nejsou přihlašovací údaje a tokeny | Logger maskuje `Authorization` a těla s tokeny; nginx z hlaviček zapisuje jen `Referer` (bez dotazu), `User-Agent` a `X-Forwarded-For`, nikdy `Authorization` ani cookie; cestu zapisuje bez dotazu jako app a u přihlašovacích cest píše do chybového logu jen kritická selhání brány samé, která nesou celý řádek požadavku (AUD-016); tokeny API nikdy v URL (R16) | #17, #14 | návrh |
| 7.1.2 | V logu nejsou jiná citlivá data | Jen `sub`, ne jméno (AUD-007); obsah psaný uživatelem se neloguje (AUD-003); RUM bez osobních údajů (FE-07) | #17, #96 | návrh |
| 7.1.3 | Logují se bezpečnostní události | Audit `mish.audit`: úspěchy zápisů, `denied`, `failure` (AUD-001–005, AUD-009); chyby validace jako `warn` | #17 | návrh |
| 7.1.4 | Záznam má údaje pro časovou osu | ECS `@timestamp`, `trace.id`, `user.id`, `event.action`, `event.outcome` | #17 | návrh |
| 7.2.1 | Logují se rozhodnutí o autentizaci | Přihlášení: události Keycloaku (`eventsEnabled`); app loguje odmítnutý token (`401`) bez tokenu | #100, #17 | mezera (události Keycloaku vypnuté) |
| 7.2.2 | Logují se rozhodnutí o přístupu, všechna zamítnutá | `denied` do auditu z `checkOrder` (AUD-005) | #17 | návrh |
| 7.3.1 | Ochrana proti log injection | Strukturovaný JSON log (ECS), hodnoty jako pole, ne skládaný text | #17 | návrh |
| 7.3.3 | Bezpečnostní logy chráněné proti změně a čtení | Odesílání mimo VM do úložiště, kam app nepíše zpětně (T-X-04) | #96 | mezera (M4) |
| 7.3.4 | Synchronizovaný čas v UTC | Čas VM přes NTP, logy v UTC | #100 | návrh |
| 7.4.1 | Obecná chybová hláška s ID pro podporu | `Problem` s `code` a `instance` = korelační ID; text z katalogu (#64) | #17, #64 | návrh |
| 7.4.2 | Jednotné zpracování výjimek | `Result` + převod na `Problem` na hranici HTTP (KD-02); žádné tiché `catch` (KD-01) | #17 | návrh |
| 7.4.3 | Poslední záchranný handler | Globální filtr výjimek v NestJS → `500 INTERNAL_ERROR`; error boundary ve shellu (MF-06) | #17, #18 | návrh |

## V8 Ochrana dat

| # | Požadavek (zkráceně) | Jak splněno | Issue | Stav |
|---|---|---|---|---|
| 8.1.1 | Citlivá data se necachují na serverových komponentách | nginx bez `proxy_cache` pro `/api` (R16) | #14 | návrh |
| 8.1.2 | Dočasné kopie citlivých dat chráněné nebo smazané | Dočasné soubory nahrávání se mažou po operaci (AS-06); dumpy záloh šifrované age už při streamování, nešifrované na disk nejdou (W15) | #17, #93 | splněno (zálohy), návrh (nahrávání) |
| 8.1.3 | Minimum parametrů v požadavku | Kontrakty bez skrytých polí; identita jen z tokenu | #8 | návrh |
| 8.1.4 | Detekce a alert na neobvyklý počet požadavků | Rate limit v nginx + alert z monitoringu (#96) | #96 | mezera (M4) |
| 8.1.4 (fáze 3) | Limit a alert u příjmu učebních událostí | 120 událostí/min na uživatele, 6 000/min na proces (AN-043), nginx zóna `learning` 20 r/s na IP; varování `learning-rate-limited` v logu (bez pseudonymu); alert až s #96 | AN-7, AN-10 | splněno (limity, k6 `learning.js` 300 studentů bez `429`); alert mezera (M4) |
| 8.2.1 | Hlavičky proti cachování citlivých dat v prohlížeči | Service kit dává odpovědím app výchozí `Cache-Control: no-store` (JSON odpovědi a problem+json, které ověřují testy: guard, neznámá route, chyba 500, 413 limitu těla před Nest); operace s vlastní politikou ji přepíše: soubory modelu a obrázky kapitol `private, max-age=31536000, immutable` (učební obsah, ne osobní údaje, R16), příznaky a souhrn `public, max-age=60`, návody `private, no-cache`, heatmapa `private, no-store`, SSE `no-cache, no-transform` | #17, #14, #367 | splněno (#367: `packages/service-kit/tests/nest/kit.test.ts` describe „default response headers (#367)“, `apps/api/tests/app.test.ts` describe „api app“ (no-store u JSON a problem+json, `/api/flags` si drží svou politiku), `apps/api/tests/modules/operations/operations.test.ts` „SSE keeps exactly one Cache-Control“, testy operací s vlastní politikou; přes bránu `e2e/specs/api-headers.spec.ts`) |
| 8.2.2 | V úložišti prohlížeče nejsou citlivá data | Tokeny jen v paměti (R16); v `localStorage` jen nastavení zobrazení, potvrzení informace o cookies a stav prohlídky systému (`mish.tour-seen.<sub>`, pseudonymní `sub`, #456); v `sessionStorage` stav přihlašování a odhlášení, místo na stránkách a kontext kurzu. Úplný výčet včetně IndexedDB (řádek níže) je v `apps/shell/src/info/browserStorage.ts`, zobrazuje ho část Cookies v Informacích o aplikaci a test ho porovnává se zdroji (#474, #1003) | #21 | návrh |
| 8.2.2 (v1.1) | IndexedDB: neuložené odpovědi a rozepsané koncepty | `mish-attempts` (R65) a `mish-drafts` (R57) drží jen vlastní odpovědi studenta / rozepsaný obsah učitele pod klíčem `sub`, nikdy token, klíč ani výsledek; fronta ≤ 20 záznamů × 100 odpovědí, smazání po odevzdání, uzavření, `deadline + 15 s`/24 h, koncept po uložení a 7 dnech (T-B10-01, T-B10-02) | V11-2, V11-3 | splněno; zbytek T-V11-R2 (sdílené PC do konce pokusu) |
| 8.2.3 | Po skončení relace se data v prohlížeči smažou | Odhlášení zahodí tokeny a cache TanStack Query (`queryClient.clear()`) | #21 | návrh |
| 8.2.3 (v1.1) | Odhlášení smaže data v IndexedDB | `signOut` čeká na `clearLocalData()` (smaže `mish-attempts` i `mish-drafts`, max 500 ms, nikdy nevyhodí); test i s `indexedDB`, který vyhodí výjimku | V11-3 | splněno (e2e odhlášení v `kvizy-offline.feature`); zbytek T-V11-R3 (jiná karta) |
| 8.3.1 | Citlivá data v těle nebo hlavičce, ne v URL | ID v cestě nejsou osobní údaje; filtry podle jména autora jsou veřejné údaje obsahu; tokeny v hlavičce | #8 | návrh |
| 8.3.1 (v1.1) | Kód pro zápis jen v těle | `joinGroup` nese kód v těle `POST`, nikdy v URL; pole `autoComplete=off`; kód se nikdy neloguje ani neaudituje (CRS-017) | V11-7, V11-8 | splněno |
| 8.3.1 (fáze 3) | Pseudonym ani identita v URL | Příjem i přehledy berou identitu z tokenu; období a filtr exportu v těle `POST`; pseudonym nikdy v URL ani v logu (S9) | AN-7, AN-9 | splněno |
| 8.3.2 | Uživatel může data exportovat a smazat | Výpis a výmaz osobních dat (zástupná operace `/personal-data/**`, #110) | #110 | mezera (M4) |
| 8.3.2 (fáze 3) | Student vidí svá analytická data, export a výmaz | „Data o mém učení“ v profilu: kategorie, počty, nejstarší záznam, retence (AN-051); port `erase` maže záznamy, námitku i outbox (AN-004), routa výmazu až #110; export pro výzkum jen správce, překlíčovaný (AN-061) | AN-2, AN-8, AN-9 | splněno (přehled, port výmazu); routa výmazu mezera (M4, #110) |
| 8.3.3 | Jasné informace o zpracování a souhlas | Informační cookie lišta (#68), prohlášení o zpracování (#39, #110); RUM bez souhlasu, protože bez osobních údajů | #68, #39, #110 | mezera (M4) |
| 8.3.3 (fáze 3) | Informace o zpracování a námitka | Stránka Informace `#learning-analytics` (zástupná místa `[DOPLNÍ PROVOZOVATEL]` do schválení, #136), námitka v profilu, kterou server ověří při každém příjmu, v souhrnech a v exportu (AN-050, AN-052, AN-9); sběr v produkci vypnutý do schválení pověřencem | AN-8 | splněno (námitka, exit-an); text a schválení mezera (#110, #136) |
| 8.3.4 | Citlivá data identifikovaná, politika zacházení | Jako 1.8.1 | #110 | mezera (M4) |
| 8.3.4 (fáze 3) | Klasifikace analytických dat | Pseudonymní osobní údaje o učení, popis pro pověřence v [analytics.md](../analytics.md) (účel, kategorie, retence, kdo co vidí, otevřené otázky); hranice B11 v [analýze hrozeb](threat-model.md#b11--učební-události-prohlížeč--příjem-outbox--analytics-export) | AN-1, AN-10 | návrh (čeká na pověřence, T-AN-R1) |
| 8.3.4 (Po v1) | Zacházení s historií, úryvky a heatmapou | Historie kapitoly může nést smazané pasáže, proto jen vlastník a správce (T-B7-12); úryvky jen z kapitol, které volající smí číst, ≤ 3 × 160 znaků, žádný text starší verze (T-B7-13); heatmapa a dosah kapitoly jako agregace k ≥ 5 bez počtu pod 5, heatmapa v pásmech s denní uzávěrkou, popis pro pověřence v [analytics.md](../analytics.md#heatmapa-výběrů) (T-B11-12, T-B11-13); nová kategorie osobních údajů žádná | PV-9, PV-10, PV-11, PV-13 | splněno; zbytek T-PV1-R1 (čeká na pověřence) |
| 8.3.5 | Přístup k citlivým datům auditovaný, pokud to vyžaduje předpis | Čtení výsledků cizích studentů se ve v1 neaudituje; rozhodne pověřenec (#110) | #110 | mezera (M4) |
| 8.3.5 (fáze 3) | Audit přístupu k analytickým datům | Spuštění exportu a změna námitky auditované (AUD-010: iniciátor, období, počet; bez pseudonymu); čtení agregací se neaudituje (bez osobních údajů, k ≥ 5) | AN-8, AN-9 | splněno |
| 8.3.6 | Citlivé údaje v paměti přepsané po použití | JavaScript neumí spolehlivě přepsat paměť; tokeny krátce žijí | – | odchylka: omezení platformy |
| 8.3.7 | Šifrování citlivých dat schválenými algoritmy | Disk VM šifruje provozovatel (k dohodě #114), zálohy šifrované (#93); šifrování na úrovni polí ve v1 ne | #93, #114 | mezera (M4) |
| 8.3.8 | Retence osobních dat a automatické mazání | Doby uchování a úloha výmazu (#110) | #110 | mezera (M4) |
| 8.3.8 (fáze 3) | Retence analytických dat | TTL 395 dní nad `ts` (AN-003, migrace), předaný outbox 7 dní, mrtvé záznamy outboxu 365 dní od dead-letteru (`OUTBOX_DEAD_RETENTION_DAYS` ≤ 395, #317, T-AN-R10), export 24 h (AN-063), souhrny bez pseudonymu bez limitu (k ≥ 5); změna retence novou migrací ([runbook](../runbooks/analytics.md#změna-retence-surových-záznamů)) | AN-2, AN-8, AN-9 | splněno (TTL index, úklid exportu); délka retence k potvrzení pověřencem |
| 8.3.8 (Po v1) | Retence historie kapitoly | Nejvýš 20 verzí, 180 dní od nahrazení, a nejvýš 10 pojmenovaných bez časové meze (CH-080; TTL index `expireAt`, čtení filtruje i před během TTL monitoru), smazání kapitoly smaže historii ve stejné transakci, obrázky držené jen historií smaže úklid po vypršení verze (CH-042, CH-045); starší stromy modelu se uvolní denním úklidem, jakmile na ně nic neodkazuje (MOD-027) | PV-2, PV-13 | splněno (`versions.test.ts` „a version older than 180 days is gone (…)“, „deleting the chapter deletes its history in the same transaction“); zbytek T-PV1-R3 (verzi nejde smazat jednotlivě) |

## V9 Komunikace

| # | Požadavek (zkráceně) | Jak splněno | Issue | Stav |
|---|---|---|---|---|
| 9.1.1 | TLS pro všechna spojení klienta, bez návratu k HTTP | nginx jen HTTPS, HTTP → 301, HSTS (T-B1-01) | #14 | návrh |
| 9.1.2 | Jen silné šifrovací sady, ověřené nástrojem | Konfigurace podle Mozilla „intermediate“; test `testssl.sh` proti stagingu | #14, #100 | návrh (test v M4 se skutečným stagingem) |
| 9.1.3 | Jen TLS 1.2 a 1.3 | `ssl_protocols TLSv1.2 TLSv1.3` | #14 | návrh |
| 9.2.1 | Spojení na server s důvěryhodnými certifikáty | V M1 lokální CA (R19), produkce Let's Encrypt / univerzitní CA | #100 | odchylka v M1 (lokální staging), návrh pro M4 |
| 9.2.2 | Šifrovaná i vnitřní spojení (DB, správa, monitoring) | Vnitřní síť compose nešifrovaná; odesílání logů a záloh mimo VM přes TLS | #14, #96, #93 | odchylka: jako 1.2.2 |
| 9.2.3 | Šifrovaná spojení k externím systémům ověřená | Externí systémy ve v1: úložiště záloh a logů (M4), Moodle po v1 – vždy TLS s ověřením certifikátu | #93, #96 | návrh |
| 9.2.4 | Kontrola odvolání certifikátů (OCSP stapling) | `ssl_stapling on` u veřejného certifikátu | #100 | návrh (M4) |
| 9.2.5 | Selhání TLS spojení k backendu se loguje | Chyby spojení k externím systémům do logu (AS-07) | #17 | návrh |

## V11 Business logika

Business logika ve v1 je hlavně pokus o kvíz: pořadí kroků, čas, souběh a limity (ADR 0006 R42, R44, R48, R52; PLAN-M3
§4 S5, S7–S9). Hrozby jsou v [analýze](threat-model.md#b8--pokus-o-kvíz-student--assessment) (T-B8-*).

| # | Požadavek (zkráceně) | Jak splněno | Issue | Stav |
|---|---|---|---|---|
| 11.1.1 | Toky jdou jen v pořadí kroků, bez přeskočení | Stavový automat pokusu `in-progress` → `submitted`/`closed` jedním podmíněným zápisem (ASM-021, ASM-046); odpověď ani odevzdání do uzavřeného pokusu (409 `ATTEMPT_CLOSED`, ASM-047); start konceptu nebo kvízu bez přístupu 404 (D7); nový pokus až po uzavření předchozího a do `maxAttempts` (ASM-049) | M3-5 | splněno |
| 11.1.2 | Toky v realistickém lidském čase (žádné příliš rychlé odesílání) | Rychlost kroků ve v1 nic nerozhoduje: čas určuje server (`Clock`, `deadline`, tolerance 15 s, ASM-047), rychlé odeslání nic nezíská (hodnotí se jen odpovědi proti snímku), zápisy brzdí strop 2000 na pokus a zóna `attempt-write` | M3-5 | N/A (čas určuje server) |
| 11.1.3 | Limity akcí na uživatele nebo celkem | Zóny nginx `attempt-write` (5 r/s, burst 20 na token) a `submit` (IP s burstem pro NAT třídy), 1 běžící pokus na (uživatel, kvíz), `maxAttempts`; k6 300 VU bez 429 u třídy, smyčka 429 (M3-11) | M3-5, M3-11 | splněno |
| 11.1.3 (v1.1) | Limit pokusů o zápis kódem | 10 neúspěšných pokusů za 60 min na uživatele → `429 Retry-After` i se správným kódem, rezervace pokusu atomicky před vyhodnocením, TTL index (CRS-018) | V11-7 | splněno (falešné hodiny, hrany) |
| 11.1.3 (Po v1) | Limit importu z Moodlu | Import má vlastní zónu nginx `import` (30 r/m, burst 5 na adresu), oddělenou od zóny `upload` pro soubory modelu a obrázky kapitol: nahrání modelu import nevyčerpá a naopak (T-PV1-R4); statický test šablony a `smoke.sh` proti běžícímu nginx | #356 | splněno (#356) |
| 11.1.4 | Ochrana proti hromadnému zneužití (anti-automatizace) | Jako 11.1.3; přihlášení přes Keycloak (T-B5-03); anonym na API `401` | M3-5, #14 | splněno |
| 11.1.5 | Logika chráněná proti známým útokům na business logiku | Klíč nikdy ke studentovi (T-B8-01 až -03), hodnocení jen na serveru (S4 s lint mutanty), skóre z klienta se nepřijímá, výsledek neměnný (ASM-061), souběh (ASM-020 s 20 paralelními odevzdáními) | M3-2, M3-5, M3-12 | splněno |
| 11.1.5 (v1.1) | Pozdní odpověď z offline fronty | Server pravidla nemění: po `deadline + 15 s` se nepřijme (ASM-047), jen vyšší `clientSeq` (ASM-054); přehrávač řekne, co se nezapočítalo (ASM-063, T-B10-03) | V11-3 | splněno (e2e skutečný minutový limit) |
| 11.1.6 | Bez TOCTOU a souběhových chyb v citlivých operacích | Start idempotentní (unikátní index „jeden běžící“), odevzdání idempotentní podle pokusu + `Idempotency-Key`, uzavírací úloha s `ctx.fence` a podmíněným přechodem; zápis odpovědi bere jen vyšší `clientSeq` (ASM-054); oprávnění `quiz.take` nad fakty téhož čtení, ze kterého vznikne snímek (DEVCR-M3-4) | M3-4, M3-5 | splněno |
| 11.1.6 (Po v1) | Souběhy kurzů, úklidu stromů, importu a obnovy | Změna vlastníka kapitoly ‖ událost kurzu končí konfliktem (`course-grants.race.test.ts`); úklid starších stromů znovu ověří odkazy uvnitř oplocené transakce, 24 h odklad (T-B4-14); import rozhodne o cíli znovu při zápisu (S9, T-B7-14); obnova verze `409` nad verzí, `_id` verze brání dvojímu zápisu | PV-2, PV-3, PV-12, PV-13 | splněno (`models-attempts.test.ts` „MOD-027 (S6): …“, `import-target.test.ts` blok „S9: checked again when the result is written“) |
| 11.1.7 | Monitoring neobvyklých událostí v business logice | Audit čtení cizího výsledku správcem (`result.read-others`); dead-letter uzavírací úlohy a 429 zón jen v logu – alerty mimo VM až s #96 ([T-M3-R5](threat-model.md#zbytková-rizika-m3-kvízy)) | #96 | mezera (alerty M4) |
| 11.1.8 | Konfigurovatelné alerty při automatizovaném útoku | Jako 11.1.7 | #96 | mezera (M4) |

## V12 Soubory a zdroje

| # | Požadavek (zkráceně) | Jak splněno | Issue | Stav |
|---|---|---|---|---|
| 12.1.1 | Žádné velké soubory, které zaplní úložiště nebo způsobí DoS | 150 MiB na soubor (app `413 FILE_TOO_LARGE` při čtení proudu, nginx 151m jen na nahrávání a importu, bez bufferování), tělo proudem do GridFS (test růstu RSS), test 150 MB `perf/upload-150mb.ts` (M2-14, spouští se ručně) | #14, #44, M2-4 | splněno |
| 12.1.1 (v1.1) | Velikost obrázků kapitol a těla kapitoly | Obrázek ≤ 5 MB (nginx location 6m, app `413 FILE_TOO_LARGE` bez dočtení), rozměry ≤ 8192² z hlavičky; uložení kapitoly ≤ 2 MiB (nginx `2m` s problem+json, app, schéma), data URL v uložení se odmítne (#234 T4) | V11-5, V11-6 | splněno |
| 12.1.1 (Po v1) | Velikost historie a indexu hledání | Verze ≤ 2 MiB (strop obsahu), 20 verzí ≈ 40 MiB na kapitolu v nejhorším případě (`nfr.md`); položka indexu hledání ≤ 8 MiB (`ENTRY_BUDGET`, jinak bez úryvků), mapa offsetů se neukládá (DEVCR-PV-11 MAJOR-1); `previousTrees` varování > 20 stromů nebo > 10 % úložiště (MOD-028) | PV-2, PV-11, PV-13 | splněno; zbytek T-V11-R6 (strop dokumentu 16 MiB) |
| 12.1.2 | Komprimované soubory kontrolované na bomby | Vlastní čtečka ZIP: počet položek, součet deklarovaných velikostí ≤ 512 MiB, poměr komprese ≤ 100, ≤ 64 MiB přečteno na import, skutečné bajty počítané při proudu; clamd `AlertExceedsMax` → `tooLarge` (T-B7-06; bomba 64 MiB i lživý manifest testem odmítnuty) | #115, M2-11 | splněno |
| 12.1.3 | Kvóta velikosti a počtu souborů na uživatele | Limit počtu souborů a hloubky stromu modelu, zóna `upload` 30 r/m; **kvóta na uživatele po M2 chybí** (zbytkové riziko T-M2-R2) | #44 | mezera |
| 12.1.3 (v1.1) | Kvóta obrázků kapitol | Nepoužité obrázky smaže úklid po 24 h, osiřelé soubory GridFS po 1 h; **kvóta na nahrávajícího chybí** (V11-5 Q4, T-V11-R4) | follow-up | mezera |
| 12.2.1 | Typ souboru ověřený podle obsahu | Magic bytes (GLB, JPEG, PNG), OBJ a CSV jako text UTF-8 bez NUL, role ve stromu jen se svými typy (FILE-013, T-B4-05); obrázky v kapitole podle magických bajtů souboru při nahrání (data URL v uložení se odmítne, #234 T4) | #44, M2-4, M2-2 | splněno |
| 12.2.1 (v1.1) | Typ obrázku kapitoly podle obsahu | Magické bajty PNG/JPEG/WebP, ne přípona ani `Content-Type` (FILE-023); `Content-Type` odpovědi z uloženého typu | V11-5 | splněno |
| 12.3.1 | Název souboru od uživatele se nepoužije jako cesta | GridFS podle ID, název jen metadata | #23 | návrh |
| 12.3.2 | Název souboru validovaný proti LFI | Jako 12.3.1; ID podle FILE-020 | #23 | návrh |
| 12.3.3 | Ochrana proti RFI / SSRF z metadat souboru | App nestahuje URL ze souborů (odkazy v OBJ/MTL/GLB se řeší jen v rámci nahraného stromu) | #23, #20 | návrh |
| 12.3.4 | Ochrana proti reflective file download | `Content-Disposition: attachment` s pevným enkódovaným názvem, `nosniff` (FILE-016–018) | #23, #14 | návrh |
| 12.3.5 | Metadata souboru se nepředávají do systémových API | Žádné spouštění příkazů (5.3.8) | #23 | návrh |
| 12.3.6 | Nenačítá se funkčnost z nedůvěryhodných zdrojů | Bez CDN, remoty jen ze stejného originu (T-B6-01), závislosti z lockfile | #18, #13 | návrh |
| 12.4.1 | Nahrané soubory mimo web root, omezená práva | GridFS v Mongu, ne souborový systém nginx | #23 | návrh |
| 12.4.2 | Nahrané soubory kontrolované antivirem | clamd v kroku `VIRUS_SCAN` jako první krok `file-check` i importu archivu, fail-closed, EICAR v testech i e2e (D3, T-B4-01, T-B4-02); signaturový antivirus nechává zbytek T-M2-R1 | #86, M2-4, M2-11 | splněno |
| 12.4.2 (v1.1) | Antivirus u obrázků kapitol | clamd synchronně při nahrání, nedostupný → `503 Retry-After` (fail-closed), malware → `422` + audit; import obrázků clamd neprochází (T-V11-R4) | V11-5 | splněno (`images-clamd.test.ts`, EICAR) |
| 12.5.1 | Web servíruje jen povolené přípony | nginx servíruje jen adresář vydání (JS, CSS, HTML, fonty, obrázky); ostatní `404` | #14 | návrh |
| 12.5.2 | Nahrané soubory se nikdy nespustí jako HTML/JS | Stahování jen přes `/api`, `attachment` + `nosniff`; CSP | #23, #14 | návrh |
| 12.5.2 (v1.1) | Obrázek kapitoly se nespustí jako HTML/JS | Stahování jen přes `/api` s tokenem do `blob:`; `nosniff`; rastr `inline`, SVG `attachment` + CSP `default-src 'none'; sandbox`; metadata vyříznutá (FILE-025, T-B7-09) | V11-5 | splněno |
| 12.6.1 | Allow list cílů, kam server posílá požadavky | App volá jen Mongo, clamd, Keycloak (konfigurace); odchozí provoz z kontejneru app omezený sítí compose | #14 | návrh |

## V13 API a webové služby

| # | Požadavek (zkráceně) | Jak splněno | Issue | Stav |
|---|---|---|---|---|
| 13.1.1 | Všechny komponenty používají stejné kódování a parsery | UTF-8 JSON, jeden parser (Node), typy z jedněch kontraktů | #17, #21 | návrh |
| 13.1.3 | URL API neprozrazují citlivé údaje (klíče, tokeny) | Tokeny jen v hlavičce, ani pro soubory a SSE (R16) | #17, #21 | návrh |
| 13.1.4 | Autorizace na úrovni URI i zdroje | `x-mish-roles` na operaci (role) + `x-mish-permission` nad objektem (matice) | #17 | návrh |
| 13.1.5 | Požadavky s neočekávaným `Content-Type` odmítnuté | JSON jen `application/json`, nahrávání jen `multipart/form-data`; jinak `415` | #17 | návrh |
| 13.2.1 | Povolené HTTP metody odpovídají akci | Jen metody z kontraktů; ostatní `405` | #17 | návrh |
| 13.2.2 | Validace JSON schématem před přijetím | zod z kontraktů (orval, R18) | #17, #21 | návrh |
| 13.2.3 | REST s cookies chráněný proti CSRF | App cookies nepoužívá (4.2.2) | – | N/A |
| 13.2.5 | REST kontroluje `Content-Type` | Jako 13.1.5 | #17 | návrh |
| 13.2.6 | Hlavičky a tělo důvěryhodné, nezměněné v přenosu | TLS na B1 (9.1.x); vnitřní síť jako 1.2.2 | #14 | návrh |
| 13.3.1–13.3.2 | SOAP / WS-Security | SOAP se nepoužívá | – | N/A |
| 13.4.1–13.4.2 | GraphQL | GraphQL se nepoužívá | – | N/A |

## V14 Konfigurace

| # | Požadavek (zkráceně) | Jak splněno | Issue | Stav |
|---|---|---|---|---|
| 14.1.1 | Opakovatelný a bezpečný build a nasazení | CI (#13), release skript a vydání podle verze (#101), compose v repu | #13, #101 | návrh |
| 14.1.2 | Přepínače kompilátoru proti přetečení (nativní kód) | Bez vlastního nativního kódu | – | N/A |
| 14.1.3 | Konfigurace serverů zpevněná podle doporučení | nginx, Mongo, Keycloak, clamd podle T-B*; kontejnery bez roota (T-X-02) | #14, #94 | návrh |
| 14.1.4 | Aplikaci jde znovu nasadit skripty z runbooku, nebo obnovit ze zálohy | Release skript a „staging-like“ v M1 (R19); [runbook obnovy](../runbooks/backup-restore.md) a test záloha → obnova v CI (W15) | #101, #93 | splněno (M1), RTO v M4 |
| 14.2.1 | Komponenty aktuální, kontrola závislostí v buildu | Skenování v CI, Renovate (T-X-03) | #13, #94 | návrh |
| 14.2.2 | Odstraněné nepotřebné funkce, ukázky a dokumentace | Image app jen s produkčními závislostmi; Keycloak bez ukázkových klientů (`mish-e2e`, T-B5-05); Storybook se nenasazuje | #14, #100 | návrh |
| 14.2.3 | SRI u zdrojů z CDN | CDN se nepoužívá (vše ze stejného originu) | – | N/A |
| 14.2.4 | Komponenty z důvěryhodných a udržovaných repozitářů | npm registry, oficiální image (Docker Hub / Quay pro Keycloak) s pinem verze | #13, #14 | návrh |
| 14.2.5 | Inventář komponent (SBOM) | SBOM (syft, SPDX) obou image jako artefakt vydání (`release.yml`) a CI (`e2e.yml`, job `scan`), W15 | #94 | splněno |
| 14.2.6 | Omezení plochy útoku izolací knihoven třetích stran | Parsování modelů a textur v odděleném poolu úloh (R17), ne v obsluze požadavků; hlubší izolace (sandbox procesu) ve v1 ne | #17 | odchylka: otevřít, pokud se parsování modelů ukáže jako zdroj zranitelností |
| 14.3.2 | Ladicí režimy v produkci vypnuté | `NODE_ENV=production`, bez `Problem.detail` se stack trace, Keycloak bez `start-dev` | #14, #17 | návrh |
| 14.3.3 | Hlavičky neprozrazují verze komponent | `server_tokens off`, app bez `X-Powered-By` (service kit ho vypne v Express) | #14, #17, #367 | návrh (app: splněno v #367, testy jako u 8.2.1) |
| 14.4.1 | Každá odpověď má `Content-Type` s `charset` | nginx `charset utf-8`, Nest JSON `application/json; charset=utf-8`, `application/problem+json` | #14, #17 | návrh |
| 14.4.2 | Odpovědi API mají `Content-Disposition: attachment` | JSON odpovědi API bez `Content-Disposition` – brání tomu jejich vykreslení jako HTML: `nosniff`, `Content-Type` JSON, CSP; soubory vždy `attachment` | #14 | odchylka: ochranu, kterou požadavek sleduje (vykreslení odpovědi API jako stránky), dávají `nosniff` a CSP |
| 14.4.3 | Hlavička CSP | Přísné CSP z nginx (T-B1-02), test hlaviček | #14 | návrh |
| 14.4.4 | `X-Content-Type-Options: nosniff` | nginx u všech odpovědí | #14 | návrh |
| 14.4.5 | HSTS | `Strict-Transport-Security: max-age=31536000; includeSubDomains` | #14 | návrh |
| 14.4.6 | `Referrer-Policy` | `strict-origin-when-cross-origin` | #14 | návrh |
| 14.4.7 | Obsah nejde vložit do cizího webu | `frame-ancestors 'none'`, `X-Frame-Options: DENY` (doplňuje W2, kolo 2) | #14 | v řešení |
| 14.5.1 | Server přijímá jen používané HTTP metody | Jako 13.2.1; nginx odmítne `TRACE` a neznámé metody | #14, #17 | návrh |
| 14.5.2 | Hlavička `Origin` se nepoužívá k autentizaci | Autentizace jen tokenem | #17 | návrh |
| 14.5.3 | CORS jen se striktním allow listem | Frontend a API na stejném originu, CORS vypnutý; Keycloak `webOrigins` jen adresa aplikace (T-B5-01) | #14, #100 | návrh |
| 14.5.4 | Hlavičky přidané proxy jsou ověřené | App nevěří hlavičkám s identitou; `X-Forwarded-*` jen z nginx (T-B2-02, T-B2-03) | #17, #14 | návrh |

## Souhrn mezer

Mezery a odchylky, které musí vlastník vyřešit nebo zapsat do [registru rizik](../risks.md)
(otevřené do M1 exit jen tam, kde je vlastník v M1):

| Oblast | Požadavky | Vlastník | Kdy |
|---|---|---|---|
| Politika hesel, upozornění, obnova, OTP pro správce | 2.1.1, 2.1.7, 2.1.8, 2.2.3, 2.3.2, 2.5.5–2.5.7, 2.8.x, 4.3.1 | #94, #100 | M1 (politika, OTP správců), SMTP s M4 |
| Realm pro produkci bez testovacího klienta, události přihlášení ([R-23](../risks.md#registr)) | 1.2.4, 7.2.1 | #100, #101 | M1 |
| Kvóta úložiště (po v1.1 stále chybí pro soubory modelů i obrázky kapitol, [T-M2-R2](threat-model.md#zbytková-rizika-m2-nahrávání-převod-obsah-import), [T-V11-R4](threat-model.md#zbytková-rizika-v11)) | 12.1.3 | #44, follow-up v1.1 | podle spouštěče v T-M2-R2 (disk > 70 %) |
| Metadata obrázků (EXIF) – **obrázky kapitol uzavřeno ve v1.1** (T-B7-09), textury modelů zůstávají ([T-M2-R10](threat-model.md#zbytková-rizika-m2-nahrávání-převod-obsah-import)) | 8.3.x | #44 (textury) | při první textuře z fotky s polohou |
| Data v prohlížeči na sdíleném PC do konce pokusu, jiná karta po odhlášení ([T-V11-R2, R3](threat-model.md#zbytková-rizika-v11)) | 8.2.2, 8.2.3 | follow-up v1.1 | pilot (M4) |
| Logy a alerty mimo VM (po M3 i neobvyklé události pokusů: dead-letter uzavírání, 429 zón) | 1.7.2, 7.3.3, 8.1.4, 11.1.7, 11.1.8 | #96 | M4 |
| Osobní údaje: klasifikace, export a výmaz, retence, souhlas | 1.8.x, 8.3.2–8.3.5, 8.3.7, 8.3.8 | #110, #39 | M4 |
| Správa klíčů | 1.6.1 | #94, #93 | M4 |
| Vnitřní síť bez TLS a autentizace (jeden VM) | 1.2.2, 1.9.x, 2.10.1, 9.2.2 | #14 | přijaté pro v1 ([R-24](../risks.md#přijatá-rizika), čeká na podpis); otevřít při rozdělení na více strojů |
