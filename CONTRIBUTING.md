# Přispívání do MISH

Pravidla každodenní práce jsou v [`docs/development-guidelines.md`](docs/development-guidelines.md) (každé má
identifikátor, na který se odkazuje v review; odchylka od nich = nové [ADR](docs/adr/README.md)). Tady je jen postup od
změny po sloučení.

## Lokálně

```sh
nvm use && corepack enable && pnpm install     # Node 24 podle .nvmrc
pnpm turbo run lint typecheck test build       # totéž, co na PR spouští CI (na PR jen dotčené balíčky)
pnpm format:check                              # Prettier; opravit: pnpm format
```

`pnpm lint` si nejdřív postaví závislosti (typový lint čte jejich typy).

Lint hlídá i velikost funkcí v `src/` (AR-06, `mish/function-limits` v `eslint.config.js`): komponenta nebo hook smí
mít 150 řádků, ostatní funkce 100, složitost 20 (celý `switch` je jedna větev). Starší delší funkce jsou v seznamech
`function-limits.txt` jednotlivých balíčků, řádek `soubor: jméno: lines|complexity číslo`. Co dělat, když lint spadne:

- **Nová funkce nad limitem** nebo **zapsaná, která vyrostla**: rozdělte ji, nový kód dejte mimo ni.
- **Zapsaná se zmenšila nebo zmizela**, **přejmenovala se** nebo **se přesunula**: `pnpm lint:limits` v kořeni
  repozitáře a změněný seznam přidejte do commitu.
- **Přejmenovala se a zároveň přesunula**: to příkaz nepozná. Přepište na řádku ručně soubor a jméno (řádek nového
  balíčku patří do jeho seznamu), číslo nechte a spusťte `pnpm lint:limits`.
- **Konflikt v seznamu**: ponechte řádky obou stran a spusťte `pnpm lint:limits`.

`pnpm lint:limits` jen ubírá a snižuje řádky, nikdy číslo nezvýší a vypíše, kolik je běžných a kolik trvalých položek.
Řádek zmizelé funkce přepíše nejvýš na jednu jinou, stejně velkou nebo menší: se stejným jménem v jiném souboru
(přesun), nebo s jiným jménem v témže souboru (přejmenování); pozor, to platí i pro novou funkci vedle smazané. Dokud
v souboru zůstává funkce toho jména (i zmenšená pod limit, třeba jen v jedné z obou měr), žádný její řádek se
nepřepíše; platí to i pro více funkcí stejného jména. Vyrostlé a nezapsané funkce vypíše a skončí chybou. Dokud je některá nezapsaná, nezapíše žádný seznam, takže řádky zůstanou k ruční úpravě.

**Trvalá položka** má za číslem `stays: <důvod>`, například `src/a.ts: kindOf: complexity 22 stays: jeden řádek na kód`.
Patří jen plochému `switch` nebo tabulce, kterým by rozdělení nic neobjasnilo. Píše se ručně; nesmí růst o nic víc než
běžná a bez důvodu lint spadne. Přesun i přejmenování ji přenesou i s důvodem, zkontrolujte, že důvod stále platí.

**Dva PR sloučené po sobě.** Když oba mění velikost téže funkce na různá čísla, druhý narazí na konflikt v seznamu.
Výchozí větev může zčervenat jen ve dvou případech, kdy Git sloučí beze sporu: oba zapsali stejné nové číslo, ale
funkce je po sloučení ještě menší (`shrunk` nebo `gone`; stačí `pnpm lint:limits`), nebo oba prodloužili nezapsanou
funkci pod limitem a dohromady ho překročila (`over`; je třeba ji rozdělit). Opravte to hned malým PR, jinak stejnou
chybu uvidí každý další PR, jehož CI ten balíček lintuje.

Jeden balíček: `pnpm --filter @mish/<jméno> test`. E2E a celý stack: [`e2e/README.md`](e2e/README.md) a
[`docs/runbooks/e2e.md`](docs/runbooks/e2e.md).

Pokrytí testy (bez prahu): `pnpm coverage <jméno>`, např. `pnpm coverage quiz-core`. Sestaví závislosti balíčku, pustí
jeho testy a vypíše tabulku; podrobnosti po souborech a řádcích jsou v `coverage/<složka balíčku>/index.html`. Jak čísla
číst, je v [`docs/runbooks/ci.md`](docs/runbooks/ci.md#pokrytí-testy).

## Commity

[Conventional Commits](https://www.conventionalcommits.org/) (PR-01): `feat:`, `fix:`, `docs:`, `chore:`, … s
volitelným oborem, např. `fix(chapters): …`. **Hlavička má nejvýše 100 znaků**; tělo vysvětluje hlavně proč (dlouhé
řádky těla jsou jen varování). Z commitů se generuje changelog a verze (release-please), proto commitlint běží na každém
PR (`commitlint.config.js`).

## Pull request

- Větev z `main`, malý PR, nehotová funkce za příznakem funkce (PR-02, [`docs/feature-flags.md`](docs/feature-flags.md)).
- Vyplň šablonu [`.github/pull_request_template.md`](.github/pull_request_template.md): co a proč, definice hotovo
  (testy, přístupnost, rozpočty, texty, kontrakt, slovník, dokumentace, review) a jak ověřit.
- Do `main` jde jen **squash merge** (ruleset `protect-main`: PR povinný, povinné kontroly, žádný force-push). Název PR
  je tedy hlavička výsledného commitu a musí splnit pravidla výše.
- Štítek **`full-ci`** spustí celou sadu (všechny prohlížeče, Storybooky, image, trivy, záloha a obnova); dej ho PR, který
  mění lockfile, infrastrukturu, i18n nebo něco rizikového. Štítek **`needs-human-review`** říká, že PR smí sloučit až
  člověk po vlastním review. Co CI na PR hlásí a proč, je v [`docs/runbooks/ci.md`](docs/runbooks/ci.md).

## Testy

- Doménová pravidla a opravy chyb test-first (TS-01); u nové funkce aspoň jeden BDD scénář (TS-02).
- **TS-08:** časové limity UI testů řídí CI, ne jednotlivý test. Pod `CI` mají sady s Testing Library `asyncUtilTimeout`
  5 s, `testTimeout` 20 s a `hookTimeout` 30 s přes `withCiTimeouts()` z `vitest.ci.ts`; absolutní časovou mez v node
  testu piš `ciMs(ms)` z `@mish/service-kit/testing`. Neslaď pomalý test vlastním limitem ani „zahřátím“ v jednom
  souboru; runnery GitHubu jsou pomalé, proto žádné časové závody.
- Komponenta má story se všemi stavy, axe ve světlém i tmavém režimu a vizuální regresi (FE-04, TS-07).
- **TS-09:** testy patří do `tests/` vedle `src/` se stejnou strukturou (`src/scene/partsKey.ts` →
  `tests/scene/partsKey.test.ts`), i s pomocnými soubory a fixtures jen pro testy. `tests/` zrcadlí `src/`; pomocné
  soubory ze `src/test/` leží v kořeni `tests/` (`src/test/fake-jwt.ts` → `tests/fake-jwt.ts`). Stories zůstávají
  v `src/` vedle komponent. Produkční kód z `tests/` nic neimportuje. Testy jsou jen v `tests/`: guard
  `tools/guards/tests/test-layout.test.ts` selže na kterémkoli testu v `src/` a na testu, který vitest nespustí nebo
  `tsconfig.json` nezkontroluje (#500).

## Texty, kontrakty, slovník

Žádné texty natvrdo ([`docs/i18n.md`](docs/i18n.md)); změna API patří do `docs/api/*.yaml` a v případě potřeby do
[matice oprávnění](docs/security/permissions.yaml); nový doménový pojem do [`docs/glossary.md`](docs/glossary.md).

## Bezpečnost

Tajemství do repozitáře nepatří (gitleaks běží v CI). Bezpečnostní pravidla a analýza hrozeb:
[`docs/security`](docs/security/README.md).
