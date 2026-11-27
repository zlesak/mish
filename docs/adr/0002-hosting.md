# 0002 – Hosting v1

- **Stav:** přijato — tvar prostředí rozhodnut, **provozovatel k výběru** (viz „Zbývá“)
- **Datum:** 2026-11-27
- **Issue:** #99 (dohoda s provozovatelem, SLA a kontakty jsou v #114, milník M4)
- **Navazuje na:** [0001 – Stack v1](0001-stack-v1.md), [nefunkční požadavky](../nfr.md) (#112),
  zálohy #93, prostředí #100, rizika #97

## Kontext

Starý systém je popsaný pro Raspberry Pi (`docs/deployment.md` ve zlesak/mishappfrontend). Cílová
architektura z epicu (služby, Kafka, ClickHouse) by na něm neběžela a ani na jednom menším serveru by
nebyla rozumná. ADR 0001 snížilo v1 na šest komponent, takže otázka hostingu se zjednodušila na:
**kde poběží jeden virtuální stroj s docker compose a kdo za něj odpovídá.**

Rozhodnutí je na kritické cestě: M1 končí nasazením prázdného modulu „až na staging“ a staging
potřebuje stroj (F03). Provozovatel je třetí strana, proto je to nejméně jistý článek roadmapy
(validace, sekce 3) a má začít hned.

## Rozhodnutí

1. **Výchozí podoba v1: docker compose na jednom VM.**
   - **Minimum: 4 vCPU, 8 GB RAM, 200 GB disk** (SSD), Linux x86-64 s Dockerem.
   - **Zálohy mimo tento VM** (jiné úložiště, ideálně jiná lokalita; pravidlo 3-2-1 z #93).
   - Veřejná doména a TLS certifikát (Let's Encrypt nebo univerzitní CA, #100).
2. **Staging** má stejný profil jako produkce (stejné image, compose, velikost VM), aby k6 prahy
   z [`nfr.md`](../nfr.md) měřené na stagingu něco říkaly o produkci. Data na stagingu jsou
   anonymizovaná (#100).
3. **Provozovatele vybrat podle tabulky níže** v pořadí: univerzitní / fakultní IT → CESNET
   e-INFRA CZ → komerční cloud v EU jako záloha. Pořadí je doporučení, výběr potvrdí uživatel podle
   odpovědí kandidátů.
4. **Smlouva, SLA, okna údržby a kontakty** se řeší až po výběru, v #114 (M4). Toto ADR je nepotřebuje
   ke staging prostředí.

### Proč 4 vCPU / 8 GB / 200 GB

Odhad paměti podle komponent v1 (**předpoklad, ověřit měřením na stagingu**):

| Komponenta | Odhad RAM | Poznámka |
|---|---|---|
| app (NestJS, jeden proces) | 0,5–1 GB | výpočet textur při nahrání modelu je špička |
| MongoDB (replica set, 1 uzel) | 1,5–2 GB | WiredTiger cache; GridFS s modely |
| Keycloak + PostgreSQL | 1–1,5 GB | |
| clamd | 1–2 GB | signatury drží v paměti; při jejich obnově krátce víc |
| nginx | < 0,1 GB | TLS, gateway, statický frontend (shell a remoty) |
| OS, Docker, agent monitoringu (#96) | ~1 GB | |
| **Celkem** | **~5–7,5 GB** | 8 GB je minimum, ne rezerva |

CPU: běžný provoz je lehký; špičky jsou výpočet textur při nahrání a celý ročník spouštějící kvíz
naráz (zátěž v [`nfr.md`](../nfr.md)). 4 vCPU je pracovní hodnota; potvrdí ji k6 (#95).

Disk: modely a textury v GridFS podle obsahových čísel v [`nfr.md`](../nfr.md) (řádově jednotky až
nízké desítky GB), image kontejnerů, logy a lokální dočasné dumpy před odesláním zálohy. 200 GB dává
rezervu na několik let růstu. Zálohy samotné se do 200 GB nepočítají.

Pokud k6 nebo měření paměti ukáže, že minimum nestačí, zvětší se VM (vertikálně); horizontální
škálování v1 neřeší (ADR 0001).

## Zvažované varianty

### Srovnání

| Kritérium | Univerzitní / fakultní IT (VM) | Univerzitní IT (k8s) | CESNET e-INFRA CZ (VM v cloudu / Kubernetes) | Komerční cloud v EU (VM) |
|---|---|---|---|---|
| **Náklady** | neznámé — zjistit interní sazbu (může být nulová) | neznámé | pro akademické uživatele bez přímých poplatků (**předpoklad, ověřit**) | platí se měsíčně, viz odhad níže |
| **HW** | univerzita | univerzita | CESNET | poskytovatel |
| **OS a Docker** | dohodou (univerzita, nebo vývojář) | univerzita (cluster), aplikace vývojář | vývojář (VM) / CESNET (cluster) | vývojář |
| **Kapacita 4 vCPU / 8 GB / 200 GB** | běžná velikost VM, ověřit | podle kvót | podle kvót projektu, ověřit | běžná nabídka |
| **Data v EU** | ano (ČR) | ano (ČR) | ano (ČR) | ano, při volbě EU regionu; ověřit podmínky přenosu mimo EU u poskytovatele |
| **Politika univerzity** (#97, #110) | nejsnáz v souladu; osobní údaje zůstávají u správce | dtto | národní akademická infrastruktura, ověřit s pověřencem | nutná smlouva o zpracování osobních údajů, schválení IT a pověřencem |
| **Zálohy mimo VM** (#93) | univerzitní úložiště / zálohovací systém, zjistit | dtto | úložné služby CESNET, ověřit | objektové úložiště poskytovatele, jiný region |
| **Univerzitní identita** (#100) | blízko, napojení Keycloaku na univerzitní IdP nejjednodušší | dtto | bez rozdílu | bez rozdílu |
| **Vhodnost pro v1** | **nejlepší**, pokud IT poskytne VM včas | zbytečná složitost pro 6 kontejnerů ve v1; zajímavé po v1 | dobrá, pokud podmínky dovolí trvalou službu pro výuku | rychle dostupná záloha, pro staging i produkci |
| **Hlavní riziko** | rychlost vyřízení, okna údržby mimo naši kontrolu | jako vlevo + nutnost Helm/k8s už v M1 | podmínky užití (výzkum vs. produkční služba pro výuku), podpora | cena běží, osobní údaje u třetí strany |

Kubernetes (univerzitní nebo e-INFRA CZ) je cíl po v1 (ADR 0001). Ve v1 by přidal Helm/Kustomize,
ingress a správu kvót dřív, než je potřeba; #100 zmiňuje Helm „podle hostingu“, pro VM stačí compose.

### Hrubý odhad nákladů

Ceny se nevymýšlejí; kde je neznáme, je to tak napsané. Částky jsou za produkci, staging stejné
velikosti je zdvojnásobí, pokud běží trvale.

| Kandidát | Přímé náklady | Práce správce (předpoklad) | Co zjistit |
|---|---|---|---|
| Univerzitní / fakultní IT | **neznámé** | OS spravuje IT: ~1–2 h/měsíc na aktualizace aplikace; OS spravuje vývojář: ~2–4 h/měsíc navíc | interní sazba za VM a zálohy, kdo patchuje OS, lhůta zřízení |
| CESNET e-INFRA CZ | **předpoklad: 0 Kč** pro akademické uživatele | ~2–4 h/měsíc (OS na VM spravuje vývojář) | podmínky pro trvalou službu pro výuku, kvóty, podpora, úložiště záloh |
| Komerční cloud v EU | **neověřeno**: u menších evropských poskytovatelů řádově desítky EUR měsíčně za VM 4 vCPU / 8 GB, u velkých cloudů výrazně víc; + úložiště záloh a přenosy | ~2–4 h/měsíc (OS spravuje vývojář) | aktuální ceník v den rozhodnutí, cena záloh a přenosů, DPA |

Práce správce je u všech variant nejdražší položka a nese bus factor (#97): ať vyjde jakákoli
varianta, potřebuje provozní dokumentaci a druhého člověka s přístupy.

## Důsledky

- **Jeden VM = jeden bod selhání.** Dostupnost 99,5 % v semestru (≈ 3,6 h výpadku měsíčně,
  [`nfr.md`](../nfr.md)) je s jedním VM dosažitelná, pokud provozovatel řeší výpadek hostitele
  (HA virtualizace) a údržba běží mimo výuku. Vyšší dostupnost ve zkouškovém se ve v1 zajišťuje
  provozně: **zákaz nasazování a plánované údržby ve zkouškovém**, ne redundancí. Kdo garantuje HA
  hostitele, patří do #114.
- **Obnova = nový VM + compose + obnova záloh.** RTO z [`nfr.md`](../nfr.md) proto závisí na tom, jak
  rychle jde získat náhradní VM; runbook obnovy (#93) to musí změřit.
- **Infrastruktura v kódu** (#100) je ve v1 compose + skript pro přípravu VM (případně
  Ansible / cloud-init). Terraform/OpenTofu jen pokud provozovatel poskytuje API (komerční cloud,
  e-INFRA); validace ho posouvá do v1.1.
- **Monitoring** (#96) musí běžet mimo sledovaný VM, aby ohlásil jeho výpadek (externí kontrola
  dostupnosti nebo univerzitní monitoring).
- **Pro M1 nesmí čekat na produkci.** Pokud univerzitní IT nebo CESNET nestihnou staging do konce M1,
  staging začne na komerčním cloudu s anonymizovanými daty (#100) a přesune se později. Compose je
  přenositelný, takže přesun je levný.

## Kdy rozhodnutí otevřít znovu

- k6 (#95) nebo měření paměti na stagingu ukáže, že 4 vCPU / 8 GB nestačí ani po zvětšení VM.
- Přechod na služby nebo Kafku po v1 (ADR 0001) → Kubernetes.
- Provozovatel nedokáže zajistit dostupnost nebo zálohy dohodnuté v #114.

## Zbývá

- [ ] Poslat dotaz univerzitnímu / fakultnímu IT a CESNET e-INFRA CZ: VM 4 vCPU / 8 GB / 200 GB,
  Docker, veřejná doména a TLS, zálohy mimo VM, cena, kdo spravuje OS, lhůta zřízení, podmínky užití.
- [ ] Ověřit s pověřencem pro ochranu osobních údajů umístění výsledků studentů (#110, #97).
- [ ] Vybrat provozovatele a doplnit do tohoto ADR (stav → „přijato“ bez výhrady), odhad nákladů
  přepsat skutečnými čísly.
- [ ] Zřídit staging pro M1 (#99 „Hotovo“, #100).
- [ ] SLA, okna údržby, kontakty → #114.

## Odkazy

- Issues: #99 (toto rozhodnutí), #114 (dohoda s provozovatelem, M4), #112 a [`nfr.md`](../nfr.md)
  (kapacita, dostupnost), #93 (zálohy, RPO/RTO), #95 (k6), #96 (monitoring), #97 (rizika, politika
  univerzity), #98 (fáze provoz), #100 (prostředí), #110 (osobní údaje), #5 a
  [ADR 0001](0001-stack-v1.md).
- Validace roadmapy (27. 11. 2026): F03 (#99 a #112 blokují staging; rozdělit #99 na ADR a dohodu),
  sekce 3 (kritická cesta, #99 jako nejméně jistý článek), sekce 5 (compose na jednom VM).
- Starý systém: `docs/deployment.md` (Raspberry Pi, vědomě opuštěno), `infra/` (compose, nginx).
