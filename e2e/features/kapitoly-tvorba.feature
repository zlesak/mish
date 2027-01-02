# language: cs
# Tvorba a úprava kapitoly učitelkou (M2-10: #25, #48, #49, #50, mishappfrontend#79; desky KEditor, KStavy). Editor obsahu
# je Tiptap (SPIKE-editor), podkapitoly jsou nadpisy 1. úrovně (CH-015). Modely z warm-upu (seed:model, seed:chapter);
# koncept kapitoly si každý scénář vytvoří přes API a na konci smaže (lib/editor.ts).
@chapters @stack
Požadavek: Tvorba kapitoly

  Scénář: Učitelka vytvoří kapitolu se třemi podkapitolami, modely a odkazem na oblast, publikuje ji a student ji čte
    Pokud učitelka "alice" otevře editor nové kapitoly
    Když napíše kapitolu se třemi podkapitolami
    A propojí slovo "úpon" s první oblastí výchozího modelu
    A vybere výchozí model "hlavni" a pro podkapitolu 2 model "podkapitola"
    A uloží kapitolu jako koncept
    Pak zůstane v editoru uložené kapitoly a přejde na její stránku
    Když ji v editoru publikuje přes dialog s upozorněními
    Pak student "bart" kapitolu otevře a odkaz "úpon" zvýrazní oblast

  Scénář: Prázdný název, prázdný obsah a odkaz na neexistující oblast brání uložení
    Pokud učitelka "alice" otevře editor nové kapitoly
    Když zkusí kapitolu publikovat
    Pak vidí, že kapitolu nejde uložit, protože chybí název i obsah
    A na server se nic neodeslalo
    Pokud učitelka "alice" otevře svůj koncept kapitoly v editoru
    Když změní výchozí model na "podkapitola"
    A zkusí kapitolu uložit jako koncept
    Pak vidí, že kapitolu nejde uložit, protože odkaz "úpon" míří na neexistující oblast
    A na server se nic neodeslalo
    Když v Kontrole přejde na rozbitý odkaz "úpon"
    Pak je odkaz "úpon" v editoru vybraný a zkratka Ctrl+Shift+A ho nabídne k opravě

  Scénář: Přejmenování nadpisu zachová model podkapitoly, smazání nadpisu s modelem upozorní
    Pokud učitelka "alice" otevře svůj koncept kapitoly v editoru
    Když přepíše nadpis podkapitoly 3 na "Kolenní konec"
    Pak podkapitola 3 "Kolenní konec" má stále model "podkapitola"
    Když smaže nadpis podkapitoly 3
    Pak vidí upozornění, že podkapitola "Kolenní konec" měla model "podkapitola"

  # CH-075: koncept modelu v seedu patří alici (seed ho nahrává a stahuje z publikování jako ona).
  Scénář: Dialog výběru modelu nabízí vlastní koncept modelu, cizí ne
    Pokud učitelka "alice" otevře editor nové kapitoly
    Když ve výběru výchozího modelu hledá "Ukázková koule"
    Pak nabídka obsahuje model "hlavni" i "podkapitola" a svůj koncept modelu označený jako koncept
    A učitelce "dana" výběr modelu tento cizí koncept nenabídne

  Scénář: Druhé uložení téže kapitoly ve dvou oknech dostane dialog o změně
    Pokud učitelka "alice" otevře svůj koncept kapitoly v editoru ve dvou oknech
    Když v prvním okně změní název a uloží koncept
    A ve druhém okně změní název a uloží koncept
    Pak druhé okno ukáže dialog "Kapitola se mezitím změnila"

  # PV-12 (zlesak/mish#52, R93, CH-040): import z Moodle do vlastní existující kapitoly z jejího editoru.
  Scénář: Učitelka importuje knihu z Moodle na konec svého konceptu, obsah i modely podkapitol zůstanou
    Pokud učitelka "alice" otevře svůj koncept kapitoly v editoru
    Když v editoru importuje knihu z Moodle volbou "Přidat na konec"
    Pak souhrn importu říká, že na konec kapitoly přibyly 2 podkapitoly
    A dialog importu nemá vážné ani kritické chyby přístupnosti
    Když v souhrnu zvolí "Zobrazit v editoru"
    Pak editor ukazuje původní podkapitoly a za nimi podkapitoly knihy
    A podkapitola 3 "Distální konec" má stále model "podkapitola"
