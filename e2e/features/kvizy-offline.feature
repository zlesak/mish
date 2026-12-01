# language: cs
# Offline kvíz (V11-3: #137, R65; ASM-062 až ASM-064, S9, S10). Neuložené odpovědi drží přehrávač i v IndexedDB
# (klíč uživatel + pokus) a pošle je znovu po návratu sítě nebo při znovuotevření pokusu; server se nemění – co nedostal
# do `deadline + 15 s`, se nezapočítá a přehrávač řekne které. Výpadek dělá `context.setOffline` (jen Chromium, bez
# @cross-browser). Obnovení stránky úplně bez sítě aplikaci nenačte (není service worker, PWA mimo rozsah R65), proto
# se okno zavírá bez sítě a otevírá po jejím návratu.
@quizzes @stack
Požadavek: Výpadek spojení během kvízu

  Scénář: Výpadek spojení během kvízu neztratí odpovědi ani po zavření okna
    Pokud učitelka "alice" publikovala kvíz se všemi typy otázek
    A student "bart" otevře vyplňování toho kvízu
    A zodpoví otázku 1 a počká na uložení
    Když spojení vypadne
    A bez spojení zodpoví otázky 2 a 4
    Pak vidí hlášku o výpadku spojení se 2 odpověďmi na odeslání
    A v prohlížeči čekají 2 odpovědi pod jeho účtem a tímto pokusem
    Když bez spojení zavře okno
    A spojení se obnoví
    A kvíz otevře znovu
    Pak vidí nabídku pokračovat se zodpovězenými 1 z 6 otázek
    Když pokračuje v kvízu
    Pak server má uložené odpovědi na otázky 1, 2 a 4
    A v prohlížeči nečeká žádná odpověď
    Když přejde na shrnutí
    A kvíz opravdu odešle
    Pak vidí výsledek kvízu a hlášku "quiz-player:result.hiddenTitle"
    A v prohlížeči nečeká žádná odpověď

  Scénář: Spojení vypadne a vrátí se, odpovědi odejdou hned
    Pokud učitelka "alice" publikovala kvíz se všemi typy otázek
    A student "bart" otevře vyplňování toho kvízu
    Když spojení vypadne
    A bez spojení zodpoví otázky 2 a 4
    A spojení se obnoví
    Pak obě odpovědi jsou uložené bez hlášky o výpadku
    A v prohlížeči nečeká žádná odpověď

  # Vlastní přihlášení, ne relace z warm-upu: odhlášení ukončí relaci v Keycloaku a ostatní scénáře ji sdílejí.
  Scénář: Odhlášení smaže odpovědi čekající v prohlížeči
    Pokud učitelka "alice" publikovala kvíz se všemi typy otázek
    A student "bart" se přihlásí vlastní relací a otevře vyplňování toho kvízu
    Když spojení vypadne
    A bez spojení zodpoví otázky 2 a 4
    A bez spojení zavře okno
    A spojení se obnoví
    A otevře seznam kvízů a počká na obnovení přihlášení
    Pak v prohlížeči čekají 2 odpovědi pod jeho účtem a tímto pokusem
    Když se odhlásí z menu účtu
    Pak v prohlížeči nezůstala databáze odpovědí

  # Skutečný minutový limit (bez posouvání hodin, jako exit-m3): ~90 s. Po návratu sítě rozhodne, co dorazí dřív:
  # opakované uložení dostane 409 (dialog „Pokus už je uzavřený“), nebo odeslání vrátí výsledek „po vypršení času“
  # (dialog „Čas vypršel“) – oba musí říct, která odpověď se nezapočítala.
  Scénář: Odpověď, která bez spojení nedorazí do konce času a tolerance, se nezapočítá a student ví která
    Pokud učitelka "alice" publikovala minutový kvíz bez otázky na model
    A student "bart" otevře vyplňování toho kvízu
    A zodpoví otázku 1 a počká na uložení
    Když spojení vypadne
    A bez spojení zodpoví otázku 2
    A server pokus mezitím uzavře po termínu a toleranci
    A spojení se obnoví
    Pak vidí dialog konce pokusu s nezapočtenou odpovědí na otázku 2
    A v prohlížeči nečeká žádná odpověď
    Když otevře výsledek z dialogu konce času
    Pak otázka 2 výsledku je "quiz-player:result.outcome.unanswered"
    A otázka 1 výsledku má odpověď "Stehenní kost"
