# language: cs
# Sběrač učebních událostí v prohlížeči (T2, AN-7: ADR 0008 R74, R78, R79; AN-046, AN-012, AN-007). Stack e2e má
# `analytics.collect` i `analytics.client` zapnuté (scripts/stack.sh). Síťový log stránky: dávky jdou nejvýš jednou za
# 30 s a při skrytí stránky, token jen v hlavičce Authorization, nikdy v adrese. Jen Chromium (žádné rozdíly enginů).
@analytics @stack
Požadavek: Učební události z prohlížeče

  # @slow: the scenario waits for the 30 s send (playwright-bdd triples the timeout).
  @slow
  Scénář: Student čte kapitolu: dávka nejdřív po 30 s a pak při skrytí stránky, s tokenem jen v hlavičce
    Pokud student "bart" otevře testovací kapitolu a stránka zaznamenává dávky učebních událostí
    Když po 2 s přejde v pruhu postupu na další podkapitolu
    Pak první dávka odejde nejdřív 30 s po otevření a nese dobu na první podkapitole
    Když se stránka skryje
    Pak odejde druhá dávka s dobou na další podkapitole
    A všechny dávky měly token jen v hlavičce Authorization a server je přijal se stavem 202

  Scénář: Student prohlíží model: při skrytí odejde doba prohlížení a počet otočení, nic víc
    Pokud student "bart" otevře testovací model a stránka zaznamenává dávky učebních událostí
    Když model myší otočí
    A se stránka skryje
    Pak odejde jedna dávka s prohlížením testovacího modelu a aspoň jedním otočením
    A všechny dávky měly token jen v hlavičce Authorization a server je přijal se stavem 202

  Scénář: Učitel čte kapitolu a nic se neposílá
    Pokud učitel "alice" otevře testovací kapitolu a stránka zaznamenává dávky učebních událostí
    Když po 2 s přejde v pruhu postupu na další podkapitolu
    A se stránka skryje
    Pak neodejde žádná dávka učebních událostí

  Scénář: S vypnutým analytics.client student nic neposílá
    Pokud příznak "analytics.client" je pro prohlížeč vypnutý
    A student "bart" otevře testovací kapitolu a stránka zaznamenává dávky učebních událostí
    Když po 2 s přejde v pruhu postupu na další podkapitolu
    A se stránka skryje
    Pak neodejde žádná dávka učebních událostí

  # AN-8 (ADR 0008 R74, AN-050): the objection raised in the profile stops the collector of the same page without a
  # reload (the profile tells the remotes' collectors through a window event). Tagged @namitka: an After hook takes
  # bart's objection back through the API even when the scenario fails, so the other scenarios still see batches.
  @namitka
  Scénář: Student podá v profilu námitku a sběrač přestane posílat bez obnovení stránky
    Pokud student "bart" otevře testovací kapitolu a stránka zaznamenává dávky učebních událostí
    Když v aplikaci přejde do profilu a zaškrtne námitku proti sběru
    A se v aplikaci vrátí ke kapitole
    A po 2 s přejde v pruhu postupu na další podkapitolu
    A se stránka skryje
    Pak neodejde žádná dávka učebních událostí
    A stránka se mezitím neobnovila
    A po zpětvzetí námitky v profilu je přepínač zase nezaškrtnutý
