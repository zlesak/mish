# language: cs
# Exit M2 (#22, docs/runbooks/m2-exit.md): celá cesta obsahu na staging-like stacku (infra/deploy/deploy.sh + seed
# scripts/seed). Učitelka nahraje a publikuje model, napíše kapitolu s podkapitolami, modelem podkapitoly a odkazem na
# oblast a publikuje ji; student ji najde fulltextem a oblast si odkazem zvýrazní; učitelka importuje knihu z Moodle
# (syntetický ZIP sestavený v testu) do konceptu, který student nevidí; správkyně předá kapitolu jiné učitelce;
# dokumentace ukáže návod pro učitele učitelce a studentovi ne. Běží jen v projektu `exit` (Chromium), ne v běžné sadě:
# potřebuje seed data a nahrává soubory nad rámec rozpočtu nahrávání jednoho běhu sady (docs/runbooks/e2e.md).
@exit @exit-m2 @stack
Požadavek: Exit M2

  Scénář: Model, kapitola, čtení, import z Moodle, změna vlastníka a dokumentace na staging-like stacku
    Pokud staging-like stack má seed data
    Když učitelka "alice" nahraje model z OBJ, JPG a CSV a publikuje ho
    A napíše kapitolu se dvěma podkapitolami, hledaným slovem a odkazem na oblast "Rovník" nahraného modelu
    A druhé podkapitole vybere seed model "Válec (ukázka)"
    A kapitolu publikuje přes dialog s upozorněními
    Pak student "bart" kapitolu najde fulltextem podle slova z textu
    A otevře ji a odkaz zvýrazní oblast "Rovník"
    A v druhé podkapitole vidí model "Válec (ukázka)"
    Když učitelka "alice" importuje knihu z Moodle s nahraným modelem
    Pak vznikne koncept importované kapitoly, který student "bart" nevidí
    Když správkyně "carol" předá kapitolu učitelce "dana"
    Pak učitelka "dana" kapitolu může upravit a učitelka "alice" už ne
    A dokumentace ukáže návod "Vytvořit kapitolu" učitelce "alice" a studentovi "bart" ne
