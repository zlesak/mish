# Obrázky úvodní stránky (#281)

Zdroj je původní repozitář `mishappfrontend` (`src/main/resources/META-INF/resources/img/`). Převod:

- `fim-uhk-{light,dark}-480.*` a `lfhk-{light,dark}-480.*`: loga fakult zmenšená na 480 px, `cwebp -q 85 -alpha_q 100`,
  `avifenc -q 60 -s 4`, PNG jako záloha. Světlý motiv `fim-uhk-abb_xs_rgb.png` / `LFHK-337-version1-logo_lfhk.png`,
  tmavý `fim-uhk-abb_xs_rgb-neg.png` / `LFHK-337-version1-logo_lfhk_bila.png`.

Loga fakult se nesmí upravovat (barvy, poměr stran, ochranná zóna je v souboru jako průhledný okraj). Oprávnění k užití
podle manuálů vizuálního stylu obou fakult se ověřuje v #107.
