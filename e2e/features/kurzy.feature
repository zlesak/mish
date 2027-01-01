# language: cs
# Kurzy (PV-4, #228; NAV-009, CRS-004, CRS-006, CRS-030). Učitelka "alice" má publikovaný kurz tří kapitol, prostřední
# zpřístupnila jen prázdné skupině; student "bart" kurz najde v bloku Moje kurzy na přehledu, otevře první kapitolu a
# „Další kapitola“ ho přenese rovnou na třetí (nepřístupnou přeskočí), kde je „Zpět na kurz“. Kurz, jehož jediná
# kapitola patří skupině s "bartem", student "erik" (v žádné skupině) nevidí: v Moje kurzy chybí a stránka kurzu je 404.
# #389: kapitola odebraná z kurzu, zatímco student má otevřenou tu předchozí („Další kapitola“ načte kurz znovu, stránka
# chyby s `?course=` vede zpět na kurz), a „Zpět na kurz“ s právě dočtenou kapitolou (CH-030). #381: kurzy jsou samostatný
# remote s vlastní položkou „Kurzy“ v hlavní navigaci (od #457 poslední: Přehled, Modely, Kapitoly, Kvízy, Kurzy).
# #430: totéž pro „Pokračovat ve čtení“ na přehledu. #385: uložení kurzu z klávesnice nechá fokus na „Uložit změny“.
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

  Scénář: Kapitola odebraná z kurzu nevede z Další kapitola na chybu a stránka chyby vede zpět na kurz
    Pokud učitelka "alice" má publikovaný kurz tří kapitol, které student "bart" čte jen díky zpřístupnění kurzu
    Když student "bart" otevře v kurzu jeho první kapitolu a vidí Další kapitola na druhou
    A učitelka mezitím druhou kapitolu z kurzu odebere
    A student ve stejném okně zvolí Další kapitola na druhou kapitolu
    Pak je na třetí kapitole kurzu, ne na stránce chyby
    A odkaz na odebranou kapitolu v kurzu vede zpět na kurz a neříká, že je odkaz neúplný

  Scénář: Zpět na kurz ukáže právě dočtenou kapitolu jako přečtenou
    Pokud učitelka "alice" má publikovaný kurz s jedinou kapitolou o jedné podkapitole
    Když student "bart" otevře z kurzu jeho kapitolu a dočte ji
    A zvolí Zpět na kurz
    Pak stránka kurzu bez znovunačtení ukazuje kapitolu jako přečtenou

  Scénář: Přehled po dočtení kapitoly ji nenabízí v Pokračovat ve čtení
    Pokud učitelka "alice" má publikovaný kurz s jedinou kapitolou o jedné podkapitole
    A student "bart" jeho kapitolu otevřel a nedočetl
    Když student "bart" ji otevře z bloku Pokračovat ve čtení na přehledu a dočte ji
    A zvolí v hlavní navigaci Přehled
    Pak přehled bez znovunačtení tu kapitolu mezi rozečtenými nemá

  Scénář: Položka Kurzy v hlavní navigaci vede na výpis kurzů a je označená jako aktuální
    Pokud učitelka "alice" má publikovaný kurz, jehož prostřední kapitolu žádný student číst nesmí
    Když student "bart" na přehledu zvolí v hlavní navigaci Kurzy
    Pak je na výpisu kurzů, kde ten kurz má, a položka Kurzy je v hlavní navigaci aktuální
    A hlavní navigace má pořadí Přehled, Modely, Kapitoly, Kvízy, Kurzy

  Scénář: Uložení kurzu z klávesnice nechá fokus na Uložit změny
    Pokud učitelka "alice" má publikovaný kurz, jehož prostřední kapitolu žádný student číst nesmí
    Když učitelka "alice" v editoru kurzu uloží kurz klávesou Enter
    Pak se kurz uloží a fokus zůstane na Uložit změny

  Scénář: Stránky kurzů nemají vážné nedostatky přístupnosti
    Pokud učitelka "alice" má publikovaný kurz, jehož prostřední kapitolu žádný student číst nesmí
    Pak na výpisu kurzů, stránce kurzu a v editoru kurzu, i s oznámením po uložení, není vážný problém přístupnosti
