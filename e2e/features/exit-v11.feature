# language: cs
# Exit v1.1 (#22, PLAN-V11 „Exit v1.1“, docs/runbooks/v11-exit.md): rozšíření v1.1 na staging-like stacku se seed daty
# (infra/deploy/deploy.sh SEED=1 nebo scripts/seed/seed.ts). Seed dává skupinu „1. ročník (ukázka)“ s bartem, kapitolu
# jen pro ni a obrázek kapitoly uložený jako soubor. Student vyplňuje kvíz bez sítě, zavře okno a po návratu sítě se nic
# neztratí; na jiném zařízení (druhý kontext prohlížeče) mu přehled nabídne kapitolu, kde skončil, rozepsaný kvíz
# a výsledek. Učitelka vidí na přehledu koncepty, odevzdaný kvíz s průměrem a nejhorší otázkou a kvíz k opravě; editor
# kapitoly jí po zavření okna nabídne rozepsanou verzi; obrázek se nahraje jako zmenšený soubor bez metadat. Skupina,
# kód pro zápis a zpřístupnění kapitoly jen skupině; náhrada modelu používaného kvízem s dialogem dopadů a scénou staré
# verze ve výsledku i v běžícím pokusu. Scénáře jsou na sobě nezávislé (každý si svá data vytvoří a smaže). Běží jen
# v projektu `exit` (Chromium, `--grep @exit-v11`), ne v běžné sadě: potřebuje seed data.
#
# Limit R65 (ADR 0007): úplně offline obnovení stránky aplikaci nenačte (není service worker), proto se okno bez sítě
# zavírá a otevírá po jejím návratu – stejně jako kvizy-offline.feature.
@exit @exit-v11 @stack
Požadavek: Exit v1.1

  Scénář: Seed v1.1 má skupinu s kapitolou jen pro ni, obrázek kapitoly jako soubor a návody v1.1 podle rolí
    Pokud staging-like stack má seed data v1.1
    Pak obrázek seed kapitoly "Základní tvary (ukázka)" je uložený soubor, který student "bart" stáhne
    A seed skupina "1. ročník (ukázka)" učitelky "alice" má člena "bart"
    A seed kapitolu "Kapitola pro skupinu (ukázka)" student "bart" čte a student "erik" dostane 404
    A dokumentace ukáže návody v1.1 učitelce "alice" i studentovi "bart" podle rolí

  Scénář: Student nepřijde o odpovědi bez sítě a na jiném zařízení naváže v přehledu
    Pokud učitelka "alice" publikovala pro exit kvíz bez časového limitu a minutový kvíz
    Když student "bart" na prvním zařízení zodpoví otázku 1 kvízu bez limitu
    A spojení vypadne a on bez spojení zodpoví otázky 2 a 4
    Pak přehrávač hlásí výpadek se 2 odpověďmi uloženými v prohlížeči
    Když bez spojení zavře okno, spojení se obnoví a kvíz otevře znovu
    Pak server má odpovědi na otázky 1, 2 a 4 a v prohlížeči nic nečeká
    Když kvíz odešle
    Pak vidí výsledek kvízu bez limitu
    Když na prvním zařízení přečte dvě ze tří podkapitol exit kapitoly
    A spustí kvíz s časovým limitem a zodpoví v něm otázku 1
    Pak na druhém zařízení přehled studenta "bart" ukazuje exit kapitolu s postupem 2 z 3, rozepsaný kvíz a výsledek
    Když na druhém zařízení klikne u exit kapitoly na Pokračovat
    Pak otevře se exit kapitola na podkapitole 2

  Scénář: Učitelka na přehledu vidí koncept, odevzdaný kvíz s průměrem a nejhorší otázkou a kvíz k opravě
    Pokud učitelka "alice" má koncept kvízu, kvíz s nálezem a student "bart" odevzdal její kvíz
    Když učitelka "alice" otevře přehled
    Pak „Moje koncepty“ ukazují její exit koncept
    A „Nově odevzdané kvízy“ ukazují exit kvíz s průměrem 50 % a nejhorší otázkou 2
    A „Vyžaduje pozornost“ ukazuje exit kvíz s nálezem s odkazem na opravu

  Scénář: Editor kapitoly nabídne rozepsanou verzi a obrázek uloží jako zmenšený soubor bez metadat
    Pokud učitelka "alice" má vlastní koncept kapitoly pro exit
    Když v editoru kapitoly změní název a zavře okno bez uložení
    A editor kapitoly znovu otevře
    Pak editor nabídne obnovení rozepsané verze a obnoví změněný název
    Když zvolí Zrušit
    Pak dialog odchodu nabízí Zůstat, Odejít bez uložení a Uložit jako koncept
    Když zvolí Uložit jako koncept
    Pak server má kapitolu se změněným názvem a v prohlížeči nezůstala rozepsaná verze
    Když do kapitoly nahraje obrázek 3200 × 1800 px s polohou GPS v metadatech a uloží
    Pak kapitola nese obrázek jako soubor 2560 × 1440 px bez metadat a bez data URL
    A student "bart" obrázek konceptu nestáhne

  Scénář: Skupina, kód pro zápis a kapitola zpřístupněná jen skupině
    Pokud učitelka "alice" má publikovanou kapitolu pro exit skupin
    Když na stránce Skupiny založí skupinu a přidá do ní studenta "bart"
    A kapitolu zpřístupní jen té skupině
    Pak student "bart" exit kapitolu skupin čte
    A student "erik" exit kapitolu skupin nevidí ani ve výpisu a v detailu dostane 404
    Když učitelka "alice" vygeneruje kód pro zápis a student "erik" se jím zapíše
    Pak student "erik" exit kapitolu skupin čte
    Když učitelka "alice" odebere ze skupiny studenta "bart"
    Pak student "bart" exit kapitolu skupin hned dostane 404

  Scénář: Náhrada modelu používaného kvízem ukáže dopady a stará verze zůstane ve výsledku i v běžícím pokusu
    Pokud učitelka "alice" má model s kvízem na texturu a student "bart" má výsledek i běžící pokus
    Když učitelka "alice" ve formuláři modelu nahradí soubory a uloží
    Pak před uložením vidí dialog dopadů s exit kvízem
    Když zvolí Uložit i tak
    Pak model má nové soubory
    A student "bart" ve výsledku i v běžícím pokusu vidí scénu původní verze
    A student "erik" soubor původní verze nestáhne
