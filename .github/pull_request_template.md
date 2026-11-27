## Co a proč

<!-- Jedna až tři věty: co PR mění a proč. Odkaz na issue: "Closes #N" / "Refs #N". -->

## Definice hotovo

Zaškrtni, co platí; co se PR netýká, označ „n/a“ s krátkým důvodem. Pravidla jsou v
`docs/development-guidelines.md` (návrh ke schválení, #123).

- [ ] **Testy:** doménová pravidla a opravy chyb test-first (TS-01); u nové funkce aspoň jeden **BDD scénář** (TS-02)
- [ ] **Přístupnost:** axe bez `serious` / `critical` na dotčených stránkách
- [ ] **Komponenty:** nová nebo změněná komponenta má **story se všemi stavy**, story projde **axe** a vizuální regrese ve světlém i tmavém režimu (FE-04, TS-07)
- [ ] **Výkon:** rozpočty z `docs/nfr.md` v CI zelené (LCP, INP, CLS, velikost routy a remotu); nová závislost ve frontendu nezdvojuje sdílený singleton (MF-01)
- [ ] **Texty:** žádné texty natvrdo; nové texty a kódy chyb v katalogu textů (#109)
- [ ] **Kontrakt:** změna API je v `docs/api/*.yaml` (Spectral zelený) a v matici oprávnění, je-li potřeba
- [ ] **Slovník:** nové doménové pojmy v `docs/glossary.md`
- [ ] **Dokumentace:** README / `docs/` / ADR aktualizované (architektonické rozhodnutí nebo odchylka od zásad = ADR)
- [ ] **Review a CI:** nezávislé review a zelená CI před sloučením do `main`

## Jak ověřit

<!-- Příkazy, scénáře nebo snímky, kterými reviewer změnu ověří. -->
