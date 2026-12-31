# language: cs
# Modely (M2-7, #23, #46, #44, #86): nahrání, kontrola souborů, publikování, koncept a cizí model. Uživatelé jen
# z testovacího realmu: alice a dana (učitelky), bart (student). Běží proti compose stacku (@stack) ve všech třech
# prohlížečích (@cross-browser). Každý scénář si nahraje vlastní model s jedinečným názvem, takže scénáře běží vedle sebe.
@models @stack @cross-browser
Požadavek: Modely

  Scénář: Učitelka nahraje model, kontrola doběhne, model publikuje a student vybere oblast
    Pokud je přihlášený uživatel "alice"
    Když nahraje model z OBJ, JPG a CSV a publikuje ho
    Pak detail modelu ukazuje stav "models:state.published" a 3 pojmenované oblasti
    A model je ve výpisu modelů
    Když se přihlásí uživatel "bart" a otevře ten model
    Pak vidí model ve 3D scéně
    A nevidí, kde se model používá
    A přepne na texturu "koule-oblasti"
    A vybere oblast "Rovník"

  Scénář: Koncept modelu student nevidí
    Pokud je přihlášený uživatel "alice"
    A nahraje model z OBJ, JPG a CSV jako koncept
    Když se přihlásí uživatel "bart" a otevře ten model
    Pak vidí stránku "common:unavailable.title"
    A model není ve výpisu modelů

  Scénář: Učitelka cizí model neupraví
    Pokud je přihlášený uživatel "alice"
    A nahraje model z OBJ, JPG a CSV jako koncept
    Když se přihlásí uživatel "dana" a otevře ten model
    Pak detail nenabízí úpravy, publikování ani smazání
    A stránka úprav modelu jí řekne, že model upraví jen vlastník nebo správce
    A server jí publikování odmítne s hláškou "errors:NOT_PERMITTED"

  # PV-14 (#296, MOD-034, R94): nepovinná anatomická orientace; kostka pohledů v detailu modelu podle ní pojmenuje
  # pohledy latinsky (Firefox na Linuxu nemá WebGL 2, scénu a kostku tam přeskočí).
  Scénář: Učitelka nastaví modelu anatomickou orientaci a zase ji smaže
    Pokud je přihlášený uživatel "alice"
    A nahraje model z OBJ, JPG a CSV jako koncept
    Když v úpravách modelu nastaví orientaci dopředu "-x" a nahoru "+z" a uloží
    Pak model má orientaci dopředu "-x" a nahoru "+z"
    A kostka pohledů v detailu modelu pojmenuje pohled z "−X" "Zepředu (anterior), Ant"
    Když v úpravách modelu orientaci smaže a uloží
    Pak model nemá orientaci
    A kostka pohledů v detailu modelu nepojmenuje žádný pohled "Zepředu (anterior), Ant"
