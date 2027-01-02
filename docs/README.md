# docs

Rozcestník dokumentace repozitáře. Proč je to rozdělené takhle: rozhodnutí a pravidla se mění pomalu a mají se číst
jako celek, kontrakty a katalogy jsou strojově kontrolované a runbooky se mění s infrastrukturou.

## Nový v projektu

| Co | Kde |
|---|---|
| Úvod pro vývojáře (mapa, spuštění, jak co přidat) | [`developer-start.md`](developer-start.md) |
| Provoz: který runbook kdy, plán údržby | [`runbooks/README.md`](runbooks/README.md), [`runbooks/maintenance.md`](runbooks/maintenance.md) |
| Předání projektu nástupci | [`handover.md`](handover.md) |

## Rozhodnutí a pravidla

| Co | Kde |
|---|---|
| Architektonická rozhodnutí a proč (ADR 0001–0010, rozhodnutí M0 D1–D8) | [`adr/`](adr/README.md) |
| Vývojové zásady (identifikátory pravidel AR, KD, MF, TS, PR, …) | [`development-guidelines.md`](development-guidelines.md) |
| Slovník pojmů cs ↔ en | [`glossary.md`](glossary.md) |
| Katalog doménových pravidel | [`domain-rules.md`](domain-rules.md) |
| Nefunkční požadavky (výkon, kapacita, dostupnost, prohlížeče) | [`nfr.md`](nfr.md) |
| Registr rizik | [`risks.md`](risks.md) |
| Migrace dat (nemigruje se, D8) | [`data-migration.md`](data-migration.md) |

## Kontrakty a návody

| Co | Kde |
|---|---|
| OpenAPI kontrakty modulů (z nich se generuje `@mish/api-client`) | [`api/`](api/README.md) |
| Katalog doménových událostí (outbox) | [`events.md`](events.md) |
| Příznaky funkcí | [`feature-flags.md`](feature-flags.md) |
| Texty, překlady a formáty | [`i18n.md`](i18n.md) |
| Matice oprávnění, analýza hrozeb, ASVS L2 | [`security/`](security/README.md) |
| Persony uživatelů pro ruční testování | [`testing/personas.md`](testing/personas.md) |

## Runbooky ([`runbooks/`](runbooks))

Postupy pro provoz a vývoj ([rozcestník](runbooks/README.md), [plán údržby](runbooks/maintenance.md)): [lokální stack](runbooks/local-stack.md), [nasazení](runbooks/deploy.md),
[záloha a obnova](runbooks/backup-restore.md), [e2e](runbooks/e2e.md), [CI](runbooks/ci.md),
[analytika učení](runbooks/analytics.md), [monitoring](runbooks/monitoring.md), [snímky návodů](runbooks/guide-screenshots.md).

## Záznamy o uzavření milníků

Historické záznamy v [`history/`](history/README.md), co se při uzavření ověřilo a jak (neměnit zpětně, jen opravovat odkazy):

- exit runbooky: [M2](history/m2-exit.md), [M3](history/m3-exit.md), [v1.1](history/v11-exit.md), [analytika učení](history/an-exit.md), [Po v1](history/pv1-exit.md) (ruční kontrolní
  seznam; automatizují ho `exit-*.feature` v [`e2e/features`](../e2e/features));
- pokrytí pravidel a scénářů: [M2](history/acceptance-m2.md), [M3](history/acceptance-m3.md), [v1.1](history/acceptance-v11.md), [analytika učení](history/acceptance-an.md), [Po v1](history/acceptance-pv1.md), [ADR 0010](history/acceptance-0010.md) (každé
  issue a pravidlo → kde je ověřené).

Další rozcestníky: [kořenové README](../README.md), [`packages/`](../packages/README.md),
[`tools/`](../tools/README.md), [`apps/api`](../apps/api/README.md), [`e2e/`](../e2e/README.md),
[`infra/`](../infra/README.md), [`scripts/seed`](../scripts/seed/README.md); přispívání: [`CONTRIBUTING.md`](../CONTRIBUTING.md).
