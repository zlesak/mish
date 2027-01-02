# Runbook: účty a role

Účty žijí v Keycloaku (realm `mish`). Samoobslužná registrace zapnutá není, univerzitní přihlášení zatím napojené není
(#100) a produkční realm ještě neexistuje, takže jediný způsob je dnes **`kcadm.sh` v kontejneru**. Administrátorská
konzole je na bráně zavřená ([local-stack.md](local-stack.md#administrace-keycloaku)). Příkazy vycházejí z
konfigurace realmu a dokumentace Keycloaku; **na stacku je zatím nikdo nevyzkoušel** (kromě odemčení jednoho
účtu, které dělá `infra/scripts/smoke.sh`).

Role se dávají skupinou: `MISH-ucitele` = učitel, `MISH-spravci` = správce; `student` má každý. Správce nemá práva
učitele, kdo potřebuje obojí, je v obou skupinách.

## Přihlášení k nástroji

Staging-like stack a VM; na vývojovém stacku místo `infra/deploy/compose.sh` pište
`docker compose -f infra/compose.yaml`. `<váš účet>` je váš správcovský účet (napoprvé `KEYCLOAK_ADMIN_USER`), na heslo se
nástroj zeptá. Přihlášení nechá v kontejneru soubor s tokenem, na konci ho [smažte](#na-konci).

```bash
kc() { infra/deploy/compose.sh exec keycloak /opt/keycloak/bin/kcadm.sh "$@" --config /tmp/kcadm.config; }
kc config credentials --server http://localhost:8080/auth --realm master --user <váš účet>
```

## Přidat člověka

```bash
kc create users -r mish -s username=<login> -s enabled=true \
  -s firstName=<jméno> -s lastName=<příjmení> -s email=<e-mail>
kc set-password -r mish --username <login> --temporary        # dočasné heslo, při prvním přihlášení se změní
```

Do skupiny ve studiu ho učitel může přidat až poté, co se jednou přihlásil.

## Dát nebo odebrat roli

```bash
kc get users -r mish -q username=<login> -q exact=true --fields id,username
kc get groups -r mish --fields id,name
kc update users/<id uživatele>/groups/<id skupiny> -r mish -s realm=mish -s userId=<id uživatele> \
  -s groupId=<id skupiny> -n                                   # přidat
kc delete users/<id uživatele>/groups/<id skupiny> -r mish    # odebrat
```

Změna se projeví po novém přihlášení nebo obnovení tokenu.

## Zablokovat účet, odemknout po chybných heslech

```bash
kc update users/<id uživatele> -r mish -s enabled=false
kc delete attack-detection/brute-force/users/<id uživatele> -r mish   # odemkne jeden účet
kc delete attack-detection/brute-force/users -r mish                  # odemkne všechny zamčené
```

## Na konci

```bash
infra/deploy/compose.sh exec keycloak rm -f /tmp/kcadm.config
```
