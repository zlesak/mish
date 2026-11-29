# language: cs
# Přihlášení a role (W10 Done, AUTH-016/017/018, NAV-003; přeneseno z e2e/auth.spec.ts W10 a ze starého systému:
# auth-role-guard, student-no-teacher-routes, navigation-access). Uživatelé jen z testovacího realmu: alice (učitel),
# bart (student). Běží jen proti compose stacku (@stack), ve všech třech prohlížečích (@cross-browser).
@auth @stack @cross-browser
Požadavek: Přihlášení a role

  Scénář: Student se přihlásí z menu účtu a vrátí se na stránku, ze které vyšel
    Pokud nepřihlášený návštěvník otevře stránku "/chapters"
    Když se přihlásí z menu účtu jako "bart"
    Pak je zpět na stránce "/chapters" s nadpisem "chapters:page.title"
    A menu účtu patří uživateli "bart"
    A v adrese nezůstal autorizační kód
    A žádný token z Keycloaku není ve Web Storage

  Scénář: Student nemá přístup na stránku učitele
    Pokud je přihlášený uživatel "bart"
    Když otevře stránku "/models/novy"
    Pak vidí stránku "shell:forbidden.title" s důvodem "errors:ROLE_REQUIRED"
    A nevidí text "models:form.drop.title"

  Scénář: Učitel jde ze stránky učitele přes přihlášení zpět a obnovení stránky ho neodhlásí
    Pokud nepřihlášený návštěvník otevře stránku "/models/novy"
    Když se na přihlašovacím formuláři přihlásí jako "alice"
    Pak je zpět na stránce "/models/novy" s nadpisem "models:create.title"
    Když obnoví stránku
    Pak vidí nadpis "models:create.title" bez nového přihlášení
    A žádný token z Keycloaku není ve Web Storage

  # Vlastní přihlášení, ne relace z warm-upu: odhlášení ukončí relaci v Keycloaku a ostatní scénáře ji sdílejí.
  Scénář: Odhlášení ukončí relaci i v Keycloaku
    Pokud nepřihlášený návštěvník otevře stránku "/models/novy"
    A přihlásí se na přihlašovacím formuláři jako "alice"
    Když se odhlásí z menu účtu
    Pak je na úvodní stránce jako nepřihlášený návštěvník
    A stránka učitele "/models/novy" znovu chce heslo

  # Neexistující jméno, ne alice ani bart: ochrana proti hádání hesel v Keycloaku nezamkne nikoho, kdo běží vedle.
  Scénář: Chybné jméno nebo heslo je chyba přihlášení, ne vypršený čas
    Pokud nepřihlášený návštěvník otevře stránku "/models/novy"
    Když se na přihlašovacím formuláři přihlásí neexistující uživatel
    Pak přihlašovací formulář hlásí chybné jméno nebo heslo

  Scénář: Nepřihlášený návštěvník zůstane na veřejné stránce bez chyby
    Pokud nepřihlášený návštěvník otevře stránku "/"
    Pak vidí nadpis "shell:home.title" bez nového přihlášení
    A menu účtu nabízí přihlášení
    A stránka nehlásí žádnou chybu
