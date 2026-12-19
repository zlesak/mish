# @mish/3d-viewer

3D scéna MISH (#20) jako React komponenta: Three.js prohlížeč s ovládáním z klávesnice, výběrem oblastí (i z
comboboxu s hledáním jako klávesová alternativa kliknutí), stahováním s hlavičkou `Authorization` (R16) a náhradním zobrazením bez
WebGL 2. Singleton MF spolu s `three` (MF-01). Texty v jmenném prostoru `viewer` z `@mish/i18n`.

## Použití nad API modelů (M2-6)

```tsx
import { fromModelDetail, ModelViewer, type ModelViewerHandle } from '@mish/3d-viewer';

const input = fromModelDetail(model); // Model z getModel / listModelsByIds (@mish/api-client/models)
const viewer = useRef<ModelViewerHandle>(null);

<ModelViewer
  ref={viewer}
  models={input ? [input.model] : []}
  activeModelId={modelId}
  areas={input?.areas}
  modelName={input?.name ?? undefined}
  getToken={() => auth.token()}
  onAreaSelect={(area) => …}
/>;

// odkaz na oblast v textu kapitoly (#48): stejné zvýraznění jako výběr v comboboxu oblastí
viewer.current?.highlightArea(link.modelId, link.textureId, link.color);
```

- **`fromModelDetail(model, { fileUrl? })`** převede `Model` (detail) na vstup prohlížeče: soubor modelu, hlavní
  textura a ostatní textury jako URL `downloadModelFile` (`/api/models/{modelId}/files/{fileId}`, výchozí; token nikdy
  v URL), `version` a oblasti z CSV ostatních textur (FILE-010, FILE-011). Model bez id nebo bez souboru modelu → `null`.
  Typ vstupu je strukturální (žádná běhová závislost na `@mish/api-client`); test ověřuje, že generovaný `Model` sedí.
- **`parseAreasCsv`** čte CSV oblastí jen pro zobrazení, shovívavě (neplatný řádek přeskočí – server soubor už
  zkontroloval). Nikdy ho nepoužívat k ničemu bezpečnostnímu. `@mish/model-files` je v `main` a jeho přísný
  `parseAreasCsv` je brána (nahrání, `model-processing`, kontrola kapitoly); shovívavý parser scény zůstává oddělený
  schválně (komentář v `src/adapter/areasCsv.ts`): scéna jen vykresluje, co brána už pustila, netáhne do svého balíku
  pravidla nahrávání a starší uložené CSV prohlížeč nerozbije.
- **Nová verze modelu pod stejným id** (`version` v `models`) se načte znovu i s texturami, znovu se zobrazí a znovu se
  použije zvýraznění oblasti – i když se URL nezměnily.
- **„Model teď není dostupný“ (#50):** odpověď 404/410 na soubor modelu – na soubor modelu nebo kteroukoli jeho texturu
  (koncept pro studenta, smazaný model, soubory nahrazené novou verzí: detail u hostitele je zastaralý) – a aktivní
  model, který v `models` chybí (`listModelsByIds` ho vynechal), ukážou tento stav (`data-viewer-state="unavailable"`,
  `onUnavailable(modelId)`), ne chybu prohlížeče. Selhání se přičítá **modelu, kterému soubor patří**: viewer stahuje
  soubory všech modelů v `models`, chyba neaktivního modelu aktivní model neovlivní a ukáže se, až bude ten model
  aktivní (jen pro tutéž URL a `version`). Jiné chyby zůstávají chybou s „Zkusit znovu“.
- **`highlightArea(modelId, textureId, color)`** (ref): barva se přiřadí oblasti se stejnou tolerancí jako klik na
  model a použije se barva oblasti, takže zvýraznění je pixel po pixelu stejné jako výběr v comboboxu; výběr se ohlásí
  a zavolá `onAreaSelect`; vrací `true`. Když `modelId` ještě není aktivní, požadavek počká, až ho hostitel zobrazí
  (vrací `false`, další požadavek ho nahradí). Textura nebo barva, která neodpovídá žádné oblasti v `areas`, nic
  nezvýrazní a ve vývoji zaloguje varování (`false`).
- **Oblasti podle textury (#243):** oblasti patří textuře, k níž je CSV. Hostitel s přepínačem textur (detail modelu,
  kvíz) předá `activeTextureId` (`null` = hlavní textura) a combobox nabídne jen oblasti zobrazené textury – hlavní
  textura bez oblastí žádné, takže se combobox neukáže; přepnutí textury zruší výběr oblasti jiné textury
  (`onAreaSelect(null)`). Hostitel bez přepínače (kapitola) `activeTextureId` vynechá: nabídnou se všechny oblasti a
  vybraná se zvýrazní na hlavní textuře. `highlightArea` hledá ve všech oblastech.
- **Výběr vs. tažení (#242):** klik vybírá oblast jen bez tažení – posun ukazatele mezi stiskem a klikem nejvýš
  `CLICK_DRAG_THRESHOLD_PX` (5 px). Otáčení modelu tažením výběr nikdy nemění; klik mimo model nebo na barvu, která
  není oblastí zobrazené textury, výběr ponechá (a `onAreaSelect` nevolá). Zrušit výběr jde jen tlačítkem „Zrušit
  výběr oblasti“ v comboboxu (nebo přepnutím textury).
- **Combobox oblastí** (ARIA 1.2, seznam s automatickým doplňováním) je na nativních prvcích, bez nového singletonu
  `@mish/ui` na routě se scénou: psaní filtruje bez ohledu na velikost písmen a diakritiku a ohlásí počet, ↓/↑ mění
  aktivní volbu (`aria-activedescendant`, fokus zůstává v textovém poli), Enter vybere, Escape zavře a vrátí text
  výběru. V režimu písmen (`areaLabels="letters"`) se volby jmenují jen „Oblast C“ a hledá se jen v tom.

## Ovládací panel (#268)

- **Kroky poměrné k modelu:** zoom je násobek vzdálenosti kamery (`ZOOM_FACTOR` 1,2) v mezích
  `minDistance`/`maxDistance`; otočení má plný krok 7,5° od vzdálenosti, ze které je vidět celý model, blíž se krok
  zmenšuje úměrně vzdálenosti vůči poloměru modelu (nejméně na čtvrtinu); posun je desetina viditelné výšky záběru.
  Pevné kroky (0,1 rad, 0,5 jednotky) dělaly u malého modelu skok a u velkého skoro nic.
- **Panel:** lišta (sbalení panelu, celá obrazovka) a panel: kříž otáčení a zoomu s „Výchozí pohled“ uprostřed a
  kříž posunu se „Zaměřit oblast“ uprostřed (v jedné řadě s ním; bez vybrané oblasti zakázané). Na úzké obrazovce je
  panel pod modelem a startuje sbalený do jedné lišty.
- **Klávesy v celé scéně** (plátno i tlačítka panelu; jedna mapa `shortcutFor` pro klávesy, tooltipy,
  `aria-keyshortcuts` i nápovědu): šipky otáčejí, Shift + šipky posouvají, + a − přibližují, R výchozí pohled,
  P/B/H/Z a Shift + B / Shift + H pohledy podle os, O zaměří oblast, F celá obrazovka. Pole formulářů (input, select, textarea, contenteditable) si
  klávesy nechávají; klávesu, kterou už obsloužil vnitřní prvek (`defaultPrevented`), scéna nespustí znovu. Podržená
  písmena se neopakují (jeden přepínač, jeden let), šipky a +/− ano. Tab scéna nikdy nezachytí. Dotyk: jeden prst
  otáčí, dva prsty přibližují a posouvají.
- **Výchozí pohled a předvolby** letí k pevnému směru (`DEFAULT_VIEW_DIRECTION`, úvodní pohled zepředu zboku;
  `PRESET_DIRECTIONS` pro ±X, ±Y, ±Z; u ±Y je strana +z nahoře) a let obíhá kolem cíle
  (`orbitPoint` v `src/scene/orbitPath.ts`, ve sférických souřadnicích orbitu: vzdálenost, výška i cíl lineárně,
  azimut kratší cestou, protilehlé azimuty vždy přes stranu +x), takže z přední strany na zadní neprojede modelem a
  nepřekročí pól (obraz se na cestě zepředu shora neotočí skokem vzhůru nohama). Ostatní lety (oblast, vycentrování)
  zůstávají přímé.
- **Zaměřit oblast** volá jediný adaptér `focusSelectedArea` (`src/react/focusArea.ts`), který volá
  `ViewerController.focusSelectedArea()` z kamerové části #268 (#273): kamera přiletí k uloženému zaměření oblasti
  (vzdálenost pro aktuální pohled), zvýraznění se znovu nekreslí.
- **Uživatel proti čekajícímu zaměření:** jakýkoli pohyb kamery od uživatele (předvolba, výchozí pohled, otočení,
  zoom, posun z panelu i klávesnice, stisk, kolečko nebo gesto na plátně), zatímco se zaměření vybrané oblasti ještě
  počítá, vyhraje – pozdní zaměření kameru nepřesune, jen se uloží pro „Zaměřit oblast“, které dál letí
  (`viewGeneration`, `userTakesCamera` v `ThreeJSScene`). S `prefers-reduced-motion` předvolby i výchozí pohled skočí na místo bez letu.
- **Celá obrazovka** je Fullscreen API nad jedním prvkem (`data-fullscreen-root`), který drží scénu, nápovědu
  (skrytý popis plátna i panel „?“, #452) a oznámení prohlížeče; kde API chybí nebo je odmítnuto (iPhone Safari, iframe), prvek překryje okno
  (`data-fullscreen="fallback"`): zbytek stránky je `inert` a neroluje, Escape ji opustí (ne ten, který už spotřeboval
  tooltip nebo vnitřní prvek). Nezdařené opuštění nativního režimu jen zaloguje varování. Stavové oblasti
  (`role="status"`: průběh načítání, dostupnost) jsou uvnitř scény; vybranou oblast ohlásí ve scéně jen náhradní režim
  (v nativním zůstává stránka v accessibility tree a mluví řádek pod scénou, takže nic nezazní dvakrát). Oznámení
  (chyba, zrušení, nedostupnost, se „Zkusit znovu“) jsou pořád tentýž prvek – v celé obrazovce ho CSS jen položí přes
  scénu, takže se upozornění nepřečte znovu a fokus na „Zkusit znovu“ zůstane. **Známé omezení:** toasty shellu jsou
  mimo – v náhradním režimu je `inert` umlčí, v nativním nejsou vidět; ukážou se po opuštění celé obrazovky.

## Ovládání ve scéně (VUI)

Uživatel chtěl ovládání přímo v 3D scéně, aby bylo i na celé obrazovce, a pohledy podle os místo slov „zepředu,
shora“ (co je „nahoře“, záleží na tom, jak model leží v XYZ).

- **Comboboxy vlevo nahoře:** textura (jen hostitel s přepínačem textur: `textures` + `onTextureChange`, a jen
  s víc než jednou texturou; kapitola ani kvíz nic nepředávají) a pod ní oblasti. Obě jsou tentýž `SearchCombobox`
  (hledání, klávesnice jako u oblastí #243), textura bez tlačítka pro zrušení. Otevřený seznam je nejvýš tak vysoký,
  kolik místa zbývá pod polem ve scéně (scéna ořezává, `--combo-room`). Kvíz (`areaList="hidden"`) nemá žádný.
  Bez WebGL 2 jsou obě pole obyčejné prvky pod hlášením. Na telefonu jsou pole nad modelem (překryla by třetinu
  čtverce).
- **Vzhled** (průhlednost zvýraznění a pozadí: výchozí, nebo barva) má vlastní sbalený panel pod comboboxy (`AppearancePanel`, tlačítko
  s paletou, `aria-expanded`/`aria-controls`). Je s nimi v jednom sloupci, takže je nikdy nepřekryje. Kde se levý
  sloupec a otevřený panel ovládání nevejdou vedle sebe (úzká scéna v širokém okně; od #280 je panel užší, na 640 px
  už se vejdou), sloupec končí nad
  panelem ovládání (`--rail-room`, `src/react/railRoom.ts`) a vzhled se v něm posouvá; je navíc vykreslený nad
  panelem, takže ho nic nezakryje. Na telefonu je otevřený vzhled široký jako model, pod kostkou (popisek stěny zůstává nad
  ním), a končí nad lištou ovládání i na celé obrazovce s otevřeným panelem ovládání (bez minimální výšky, posouvá se). Příběhy `AppearanceBesideCameraPanel` (640 px) a `AppearancePhone320` (320 px a celá
  obrazovka) ověřují, že každé pole je nezakryté.
- **Kostka os** vpravo nahoře (`ViewCube`, geometrie v `src/react/cubeGeometry.ts`) je CSS 3D, žádný druhý WebGL
  kontext: scéna hlásí natočení kamery (`SceneCallbacks.onCameraTurn`, jen když se změnilo) a kostka ho zapíše přímo
  do `transform` (bez renderu Reactu za snímek). Stěny jsou tlačítka „Pohled z +X“ … „Pohled z −Z“ a letí jako
  předvolby (`actions.view`). Odvrácené stěny jsou skryté a neberou kliknutí; tažení vedle kostky dál otáčí modelem.
  Od #290 má kostka **26 pohledů**: 6 stěn, 12 hran a 8 rohů (kontury 0,5rem po obvodu každé stěny). Každý pohled má
  jedno skutečné tlačítko (na první stěně v pořadí kostky, kterou se dotýká) a kopie jen pro ukazatel na ostatních
  stěnách, takže jde kliknout z kterékoli viditelné strany; najetí zvýrazní všechny části pohledu. Kamera letí stejným
  letem jako u stěn (`actions.view(vektor)`, při omezeném pohybu skokem). Aktuální pohled (kamera do 5° od něj) je
  zvýrazněný na všech částech a má `aria-current`. **Klávesnice:** 26 pohledů je jedna zastávka v Tabu (roving focus,
  začíná +Z); šipky vlevo/vpravo se pohybují po X, nahoru/dolů po Y, PageUp/PageDown po Z, Enter nebo mezerník zvolí
  (shrnuto v nápovědě ovládání za tlačítkem „?“, `scene.hint`, #452). Šipky otáčení z #292 leží nad kostkou a jsou celé v každém pohledu;
  hrana nebo roh pod pásem šipky se zvolí z jiné stěny nebo klávesnicí. **Dotyk (`pointer: coarse`):** hrany a rohy
  neberou dotyk, jen stěny. **Nepovinná vlastnost `orientation`** (`{ front, up }`, osy modelu, např. `'+z'`/`'+y'`;
  kontrakt modelu je #296, zatím ji žádný hostitel nepředává): s ní kostka pojmenuje pohledy latinsky (Anterior,
  Posterior, Sinister, Dexter, Cranialis, Caudalis; hrany a rohy složeninou, např. Cranioanterior) a osou v závorce,
  stěna ukazuje zkratku (Ant, Post, …); bez ní jen osy jako dřív. Stěny jsou tlačítka „Pohled z +X“ … a letí jako
  předvolby (`actions.view`). Fokus na odvrácené stěně ukáže rámeček kolem kostky a popisek se jménem a klávesou (Escape
  ho skryje). Od #287 je kostka menší: stěna zpředu 3rem (dřív 4rem), nejbližší stěna nikdy
  méně než 3rem/√3 ≈ 28 px. Šikmo viděná stěna může být jen proužek: přijatá výjimka WCAG 2.5.8 (rovnocenný ovládací
  prvek) – každá stěna je v Tabu a má klávesu (P, B, H, Z, Shift + B, Shift + H). Kostka je poloprůhledná.
- **Čitelné popisky stěn (#287).** Text se nikdy nedeformuje: popisek ukazuje jen stěna, která je čelem ke kameře
  (do 41° od své osy, `cubeLabel(turn)` – dvě stěny to splnit nemohou), a je v rovině stěny pootočený tak, aby se
  četl vodorovně, i na horní a dolní stěně po kroku přes pól. Kostka ho zapisuje přímo do DOM spolu s `transform`
  (`data-facing`, `--label-turn`). Ostatní stěny jsou bez textu, jméno mají dál v `aria-label` a v popisku kostky.
- **Bez šipek (#302).** Kolem kostky nejsou žádné šipky (dřívější „Sousední stěny“ z #280, #287, `cubeNavigation`,
  krok `view(preset, from)` z kostky a sledování cíle letu zmizely): na každý z 26 pohledů se dostanete klikem na
  stěnu, hranu nebo roh, z klávesnice kroužkovým fokusem (#290, šipky na klávesnici a PageUp/PageDown se pohybují mezi
  pohledy). Při pohledu přesně na jednu stěnu jsou ostatní za ní; k nim vedou hrany a rohy přední stěny. V nízké scéně
  (celá obrazovka v okně pod 360 px výšky, od 480 px šířky) je popisek kostky vlevo od ní, aby nezakryl tlačítka
  otevřeného panelu.
- **Jeden kompaktní blok (#287).** Kostka, malé tlačítko **Výchozí pohled** (levý horní roh pole, táž akce a klávesa R
  jako v panelu ovládání) a přepínač sbalení (pravý horní roh) jsou v poli 96 px (`--cube-block`; dřív 136 px a přepínač
  navíc). Sbalená kostka je jen ikona orientace 2,5rem. **Od #302 je kostka ve výchozím stavu sbalená na každé šířce
  scény** (dřív jen pod 40rem; `--cube-default` a sledování šířky jsou pryč) a rozbalí se klepnutím; volba uživatele
  (rozbalit/sbalit) platí dál po dobu návštěvy stránky. Levý sloupec nechává bloku šířku a úzký otevřený vzhled začíná
  pod ním. Natočení i popisky jdou rovnou do DOM, React kostku při otáčení nepřekresluje.
- **Panel ovládání (#280)** je na každé šířce **sbalený** do lišty vpravo dole (na telefonu pod modelem): přepínač
  s ikonou ovladače (`aria-expanded`/`aria-controls`, tooltip; na telefonu u sbalené lišty i slovo „Ovládání“,
  `controls.showShort` – část jména tlačítka, aby se tři tlačítka vešla i do 320 px; delší překlad se zkrátí
  výpustkou, lišta nikdy nepřeteče scénu, #452), celá obrazovka,
  která je tak dostupná bez otevření, a od #452 nápověda „?“. Otevřený má **jednu mřížku 3 × 3** místo dvou vedle sebe
  (asi 208 px místo 356): čtyři směry, v horních rozích oddálit/přiblížit, v dolních výchozí pohled a zaměření
  oblasti, uprostřed přepínač **Posun místo otáčení** (`aria-pressed`) – tatáž čtyři tlačítka pak posouvají (rovné
  šipky, „Posunout …“, klávesa v tooltipu). Klávesy se nemění (šipky otáčejí, Shift + šipky posouvají). Na telefonu
  stojí otevřená lišta vedle mřížky jako sloupec (o 52 px nižší), aby na 320 × 568 v celé obrazovce zbylo místo na
  model i otevřený vzhled.
- **Nápověda ovládání za „?“ (#452).** Dlouhý odstavec kláves pod scénou je pryč: na konci lišty panelu ovládání
  (za celou obrazovkou, tedy uvnitř překážky popisků `data-callout-obstacle`) je tlačítko **Nápověda k ovládání**
  s ikonou otazníku – `Toggletip` z `@mish/ui/toggletip` (nemodální `Popover` z React Aria). Otevře se kliknutím nebo
  klepnutím (zůstane), najetím myši a fokusem z klávesnice (s nimi zmizí); zavře ho druhý stisk, Escape (spotřebovaný,
  takže náhradní celou obrazovku neopustí), klik mimo a odchod fokusu – posun stránky ani scény ho nezavře (React Aria
  by nemodální popover při každém posunu zavřel, i při tom, kterým prohlížeč „?“ pod ohybem přisune do okna). Fokus zůstává na „?“ a po zavření se na něj
  vrací. Panel se vykresluje do kořene celé obrazovky (`data-fullscreen-root`), ne do `<body>`, takže je vidět
  i v nativní celé obrazovce, a leží nad scénou i nad popisky. Nikdy nezakryje tlačítka panelu ovládání: na široké
  scéně se otevře vlevo od „?“, na telefonu (panel pod modelem, sbalený jako řádek, rozbalený jako sloupec vedle
  mřížky) nad celým panelem. Když se text do nízkého okna nevejde a panel se posouvá, je pojmenovanou oblastí
  (`role="region"`), do které Tab z „?“ vstoupí; Tab z ní pokračuje na další viditelný ovládací prvek za „?“ a panel zavře; když za „?“ žádný není (poslední prvek,
  inertní náhradní celá obrazovka) nebo fokus nepřijme, zůstane fokus na „?“ se zavřeným panelem (bez smyčky), stejně
  jako po Shift+Tab. Lišta má se třemi tlačítky výšku mřížky, takže otevřený
  panel nenarostl. Text (`scene.hint`, s L jen kde jsou popisky) zůstává v DOM skrytý jako popis plátna
  (`aria-describedby`) a popisuje i tlačítko „?“.
- **Stav přepínačů je vidět (#452).** Každé tlačítko vieweru s `aria-pressed` (přepínač posunu v mřížce, „Popisky
  oblastí“) má společný vzhled zapnutého stavu: plně navy s bílou ikonou (při najetí tmavší), ne jen jiný odstín;
  ve vynuceném kontrastu (forced colors) systémová barva výběru. Jméno se nemění, stav nese `aria-pressed`.
- **Pozadí obrázkem je pryč (#280).** Vybraný soubor šel do scény jako `data:` URL stahované přes `fetch`
  s tokenem, což CSP vydání (`connect-src 'self' blob:`) odmítne – nikdy se nezobrazil. `BackgroundSpec` je jen
  barva; jiný typ scéna odmítne s varováním.
- Scéna nikdy neroluje (oříznutý obsah by se při fokusu posunul) a má jeden sloupec široký jako ona (plátno po zúžení
  okna jinak na chvíli rozšířilo sloupec a vytlačilo kostku ven).

## Popisky oblastí (#286)

Prop `areaCallouts` (výchozí `false`) zapne nabídku popisků: u každé pojmenované oblasti zobrazené textury bod na
povrchu modelu (v barvě oblasti), krátká svislá čára a tmavý štítek s názvem hned u ní – vzhled středové scény úvodní
stránky (#302). Přepínač v ovládacím panelu (`aria-pressed`) a klávesa **L** je zapnou; volba se
pamatuje v `localStorage` (`mish.viewer.callouts`, výchozí vypnuto). Zapínají ho detail modelu (bez cizího souboru),
čtečka kapitol a náhled pro studenty.

- **Kvíz: nikdy.** Při `areaLabels === 'letters'` nebo `highlightOn === 'shown'` se popisky nevykreslí, nepočítají se
  kotvy a přepínač se nenabídne, i když host `areaCallouts` předá (MOD-024). `apps/quizzes` prop nepředává vůbec.
- Nejvýše 12 popisků: vybraná oblast má přednost, pak největší povrch. Kotvy odvrácené od kamery (povrchová normála
  v kotvě · směr < 0,1) se skryjí; zakryté kotvy zjistí `DepthProbe` na GPU (model se jednou vykreslí do malého
  hloubkového obrazu a přečte se hloubka pod každou tečkou) až po zastavení kamery, nejvýše 4× za sekundu, a skrytá
  oblast uvolní místo další v pořadí (MOD-025). Při otáčení se nic nezkouší.
- Každá oblast má hlavní kotvu a až 7 náhradních míst (`ALTERNATIVE_ANCHORS`, nejvzdálenější body největší části):
  prstenec (rovník) nemá jedno přirozené místo a po převodu do GLB padá hlavní kotva klidně na odvrácenou stranu.
  Popisek proto použije hlavní kotvu, dokud míří ke kameře (kosinus ≥ `STICKY_FACING` = 0,35), jinak nejvíce přivrácené místo; zvolené místo se drží, dokud míří aspoň tak (hystereze), takže popisek při otáčení neskáče. Popisky se ukážou podle
  přivrácení hned, před první odpovědí testu zakrytí; čtení hloubky bez odpovědi do 1,5 s (`READ_TIMEOUT_MS`) a test
  bez odpovědi do 3 s (`PENDING_MS`) se zahodí a zopakuje, takže porucha sondy nikdy neskryje všechno.
- **Jeden vzhled s úvodní stránkou (#302).** Bod, svislá čára a štítek jsou sdílená komponenta `StageCallout`
  (`@mish/ui/stage-callout`, `packages/ui/src/patterns/StageCallout/`; v návrhovém systému, ne ve vieweru, aby ji úvodní
  stránka dostala bez `three` a vzdálené aplikace přes sdílený host-only singleton `@mish/ui`);
  `HeroStage` ve shellu ji používá beze změny vzhledu. Štítek je tmavý (`--mish-color-stage-strong`, bílý text,
  AA v obou režimech podle dvojic tokenů), bod má barvu oblasti (`--callout-dot`) a na světlém pozadí scény mají bod
  i čára tenký tmavý okraj (`--callout-halo`), aby bílá čára nezmizela. Vybraná oblast má tučný štítek se dvěma
  kroužky a tlustší čáru; najetí přidá kroužek.
- Rozložení štítků je čistá funkce `layoutCallouts` (`scene/calloutLayout.ts`): štítek je hned u svého bodu, **nad ním
  nebo pod ním** (nejdřív nad, jako na úvodní stránce), napravo nebo nalevo od čáry (podle toho, kde je víc místa);
  u okraje plátna se mírně posune dovnitř, čára zůstane v bodě. Štítky se nepřekrývají, nestojí na cizím bodu ani čáře
  a jsou uvnitř plátna; v davu se štítek posune o výšku štítku dál (delší čára, nejvýše 3×). Komu se místo nenajde,
  vypadne (nejnižší priorita; vybraná oblast a největší plochy mají přednost). Delší název se zkrátí výpustkou. Vrstva
  je `aria-hidden`, štítky nejsou ve Tab pořadí; klik na štítek vybere oblast.
- Kotvy počítá worker (`kind: 'anchors'`, stejný bod jako `focusArea`, plus střední normála trojúhelníků kolem něj), po dvojici
  (model, textura) se kešují, textury jednoho modelu se počítají po jedné a nezdržují první vykreslení. Bufery
  sítě se do workeru předávají (transfer), ne kopírují. Bez WebGL2 nebo při chybě scény popisky nejsou;
  `prefers-reduced-motion` = bez animace.

## GLB s Meshopt (R28)

Převod při nahrání (M2-12) dělá z OBJ GLB s geometrií komprimovanou Meshopt. Dekodér (`meshoptimizer/decoder`, tentýž
build jako `three/addons/libs/meshopt_decoder.module.js`, wasm) se stahuje **líně jako vlastní chunk** jen pro GLB,
které má v `extensionsUsed` `EXT_meshopt_compression` nebo `KHR_meshopt_compression`; scéna s obyčejným GLB nebo OBJ ho
nestáhne ani nespustí. Dekodér kompiluje WebAssembly, takže produkční CSP potřebuje `'wasm-unsafe-eval'`; nasazená je
(`infra/nginx/snippets/headers-document.conf`, jen pro dokument, ne pro ostatní odpovědi). Kdyby chyběla, model
s Meshopt skončí ve stavu chyby a nic nespadne (test); „Zkusit znovu“ pomůže jen při chybě stažení chunku, ne při zablokování CSP (prohlížeč drží vyhodnocený modul se
zamítnutým `ready`, pomůže až nové načtení stránky). Draco ani KTX2 se nepoužívají: textury
zůstávají bezeztrátové (JPG/PNG), protože zvýraznění oblastí čte jejich pixely na CPU (KTX2 je odložené do „Po v1“ se spouštěčem, [#160](https://github.com/zlesak/mish/issues/160), [ADR 0007 R66](../../docs/adr/0007-rozsireni-v11.md#r66--ktx2-a-zvýraznění-v-shaderu-160)).

## Fixtury a Storybook

`node scripts/make-fixture.mjs` deterministicky generuje `fixtures/sample_model.glb` (33 348 B) a
`fixtures/sample_model_meshopt.glb` (stejná koule s Meshopt, 20 088 B; encoder `meshoptimizer` jen jako devDependency).
Příběhy `WithModel` a `WithMeshoptModel` ověřují v test-runneru skutečné vykreslení s texturou (≥ 50 barev ve středu
canvasu); `LoadError`, `Unavailable` a `WithoutWebGL` hlídají svůj konečný stav (`parameters.viewerState`). Axe ve
světlém i tmavém režimu a reflow 320 px u všech příběhů. Příběhy se štítkem `cube-paint` (kostka os, #305) navíc
pixelově ověří, že je vidět každá stěna otočená ke kameře; v CI běží i ve WebKitu (#319), kde chyba vykreslení kostky
vzniká – Chromium ji nezachytí.

```sh
pnpm build-storybook && node scripts/serve.mjs 6009 & pnpm test-storybook
pnpm test-storybook:webkit --includeTags cube-paint   # jako v CI (.github/workflows/viewer-storybook.yml)
```

## Rozpočet

`@mish/3d-viewer` + `three` + dekodér ≤ 250 kB gzip (docs/nfr.md, řádek scény). Rozpočty rout hlídá `e2e/specs/budgets.spec.ts` (MF-05).
