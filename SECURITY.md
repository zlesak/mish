# Bezpečnostní politika

## Hlášení zranitelnosti

Zranitelnost prosím **nehlaste veřejným issue**. Použijte neveřejné hlášení na GitHubu:
záložka **Security → Report a vulnerability**
([přímý odkaz](https://github.com/zlesak/mish/security/advisories/new)).

Do hlášení uveďte, čeho se týká (modul, endpoint, remote), jak chybu zopakovat a jaký může mít dopad. Neposílejte
skutečná osobní data studentů ani přístupové údaje.

Opravu vydáme v nové verzi a zranitelnost pak zveřejníme jako GitHub Security Advisory.
Pokud chcete, uvedeme vás v něm jako autora hlášení.

## Podporované verze

Aplikace zatím neběží v provozu. Opravy jdou vždy do větve `main` a do nejnovější vydané verze. Starší verze
opravy nedostávají.

## Co v repozitáři hlídáme automaticky

- Dependabot alerty a opravné PR u závislostí se známou zranitelností nebo malwarem.
- Secret scanning s push protection a gitleaks v CI. Tajemství do repozitáře nepatří.
- CodeQL (code scanning) a bezpečnostní testy matice oprávnění (`security-matrix.yml`).

Bezpečnostní pravidla a analýza hrozeb jsou v [`docs/security`](docs/security/README.md).
