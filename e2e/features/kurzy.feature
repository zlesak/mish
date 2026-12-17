# language: cs
# Kurzy (PV-4, #228; NAV-009, CRS-004, CRS-006, CRS-030). Učitelka "alice" má publikovaný kurz tří kapitol, prostřední
# zpřístupnila jen prázdné skupině; student "bart" kurz najde v bloku Moje kurzy na přehledu, otevře první kapitolu a
# „Další kapitola“ ho přenese rovnou na třetí (nepřístupnou přeskočí), kde je „Zpět na kurz“. Kurz, jehož jediná
# kapitola patří skupině s "bartem", student "erik" (v žádné skupině) nevidí: v Moje kurzy chybí a stránka kurzu je 404.
# Data si každý scénář vytvoří přes API (lib/courses.ts) a po sobě je smaže. Běží proti compose stacku, chromium.
@courses @stack
Požadavek: Kurzy, Moje kurzy a Další kapitola

  Scénář: Student projde kurz z Moje kurzy a Další kapitola přeskočí nepřístupnou kapitolu
    Pokud učitelka "alice" má publikovaný kurz, jehož prostřední kapitolu žádný student číst nesmí
    Když student "bart" otevře ten kurz z bloku Moje kurzy na přehledu
    A otevře z kurzu jeho první kapitolu
    A na konci kapitoly zvolí Další kapitola
    Pak je na třetí kapitole kurzu a nabízí se mu Zpět na kurz

  Scénář: Kurz, ke kterému student nemá žádnou kapitolu, pro něj neexistuje
    Pokud učitelka "alice" má publikovaný kurz s jedinou kapitolou zpřístupněnou jen skupině studenta "bart"
    Pak student "bart" ten kurz v Moje kurzy má
    A student "erik" ten kurz v Moje kurzy nemá a jeho stránka je pro něj 404

  Scénář: Stránky kurzů nemají vážné nedostatky přístupnosti
    Pokud učitelka "alice" má publikovaný kurz, jehož prostřední kapitolu žádný student číst nesmí
    Pak na výpisu kurzů, stránce kurzu a v editoru kurzu, i s oznámením po uložení, není vážný problém přístupnosti
