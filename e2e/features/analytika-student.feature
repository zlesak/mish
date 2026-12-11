# language: cs
# Moje studium (AN-6: #306, ADR 0008 R76; AN-030…AN-033): sekce v profilu studenta a blok na přehledu. Sběr učebních
# událostí je v testovacím stacku zapnutý, ale výsledek studenta „bart“ nemusí mít záznam, takže se ověřuje to, co je
# deterministické: sekce a její části existují, požadavek nenese žádné ID uživatele, učitel sekci nemá a nic nevolá.
@analytics @stack
Požadavek: Moje studium

  Scénář: Student vidí v profilu „Moje studium“ a požadavek nenese žádné ID uživatele
    Pokud student "bart" odevzdal kvíz učitelky "alice" s jednou správnou odpovědí ze dvou
    Když uživatel "bart" otevře svůj profil
    Pak profil ukazuje „Moje studium“ s částmi čtení a výsledků
    A žádost o shrnutí studia nenesla žádný parametr

  Scénář: Učitel „Moje studium“ nemá a žádné shrnutí si nevyžádá
    Když uživatel "alice" otevře svůj profil
    Pak profil nemá sekci „Moje studium“ a shrnutí se nevyžádalo
