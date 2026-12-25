# @mish/3d-viewer

3D scéna MISH (#20) jako React komponenta: Three.js prohlížeč s ovládáním z klávesnice, výběrem oblastí (i z
seznamu oblastí s hledáním jako klávesová alternativa kliknutí), stahováním s hlavičkou `Authorization` (R16) a náhradním zobrazením bez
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

// odkaz na oblast v textu kapitoly (#48): stejné zvýraznění jako výběr v seznamu oblastí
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
- **`data-viewer-state`** na kořeni prohlížeče čtou hostitelé (styly čtečky, kvíz: kdy model není a kdy je
  vykreslený), hodnoty se proto nemění bez nich: `starting` (scéna vzniká), `loading` (stahuje nebo zpracovává model),
  `idle` (model je vykreslený, nebo žádný není zvolený), `cancelled` (načítání zrušeno), `error` (nenačteno, se „Zkusit
  znovu“), `unavailable` (model není dostupný, níže), `lost` (prohlížeč vzal kontext WebGL), `fallback` (bez WebGL 2).
- **„Model teď není dostupný“ (#50):** odpověď 404/410 na soubor modelu (koncept pro studenta, smazaný model, soubory
  nahrazené novou verzí: detail u hostitele je zastaralý) a aktivní model, který v `models` chybí (`listModelsByIds` ho
  vynechal), ukážou tento stav (`data-viewer-state="unavailable"`, `onUnavailable(modelId)`), ne chybu prohlížeče.
  Selhání se přičítá **modelu, kterému soubor patří**: viewer stahuje soubory všech modelů v `models`, chyba
  neaktivního modelu aktivní model neovlivní a ukáže se, až bude ten model aktivní (jen pro tutéž URL a `version`).
  Jiné chyby zůstávají chybou s „Zkusit znovu“. Když se o soubor žádá znovu (přepnutí zpět na model, nová verze),
  stará hláška zmizí a je vidět průběh.
- **Plocha bez textury** (#838): scéna má jen okolní světlo, aby se textury a barvy oblastí kreslily, jak jsou.
  Materiál bez barevné mapy by tak byl jedna plochá barva, proto ho `src/scene/shapeShading.ts` stínuje podle
  natočení ke kameře a světlu, které se hýbe s ní: jen úprava shaderu těchto materiálů (žádné světlo ve scéně, u
  materiálu s mapou se kód nepřeloží). Vlastní barva (materiál, vrcholy) zůstává zhruba v dosavadním jasu, bílá a
  skoro bílá přejde do šedé. Mění se jen rozptýlené světlo: zastínění (`occlusionTexture`), propustnost a záře
  materiálu zůstávají. Stejně ve scéně i na obrázku modelu. Neosvětlený materiál (`KHR_materials_unlit`) se
  nemění.
- **Model bez hlavní textury** (GLB s texturou uvnitř): `activeTextureId={null}` je původní vzhled souboru, seznam
  oblastí v něm nabízí oblasti všech textur a vybraná se kreslí na své textuře oblastí s ostatními plochami ztlumenými
  (MOD-036). Hostitel s přepínačem textur ho uvádí jako první volbu `{ id: null, … }`.
- **Zvolená oblast** přežije „Zkusit znovu“ / „Načíst znovu“; chybí-li textura, kterou potřebuje, řádek výběru řekne,
  že zvýrazněná není.
- **Vyměněná hlavní textura** (stejný model, jiná `mainTextureUrl`): původní obraz zůstává, dokud nová nedorazí – i po
  zrušení nebo chybě. **Otázka kvízu** (`mode="quiz"`, i editor otázky s `highlightOn="shown"`) s jinou zobrazenou texturou je naopak nová scéna:
  barvy a obtažení předchozí otázky za ni nikdy nestojí (soubor modelu se žádá znovu).
- **Chyba textury** (i 404/410) model neskryje: u vykresleného modelu hlásí „Texturu se nepodařilo načíst“; hostitel se
  o ní dozví přes `onError` (404/410 bez hlášení selhání). Patří URL textury: zmizí, když ji hostitel vymění nebo odebere, nebo když se textura z téže URL později
  načte.
- **Model stahuje jen jeho zobrazení.** Volba textury nebo oblasti u modelu, který na scéně není (nepodařil se, nebo
  je zrušený), nic nestahuje; použije se, až se model vykreslí („Zkusit znovu“, „Načíst znovu“, přepnutí na model, nová
  verze).
- **„Zrušit načítání“:** co je na scéně, zůstává použitelné (textury i oblasti se přepínají). Pro model, který na scéně
  není, se po zrušení nestahuje nic – ani když hostitel předá nové pole `models` nebo jinou URL textury. Zrušení končí
  „Načíst znovu“, přepnutím `activeModelId`, jinou URL modelu či `version`. Zrušíte-li až při zpracování staženého
  souboru, model se vykreslí a oznámení o zrušení zmizí. U vykresleného modelu ho ukončí i nové stahování, o které si
  řekne hostitel (vyměněná textura), s vlastním průběhem a „Zrušit načítání“.
- **`highlightArea(modelId, textureId, color)`** (ref): barva se přiřadí oblasti se stejnou tolerancí jako klik na
  model a použije se barva oblasti, takže zvýraznění je pixel po pixelu stejné jako výběr v seznamu; výběr se ohlásí
  a zavolá `onAreaSelect`; vrací `true`. Když `modelId` ještě není aktivní, požadavek počká, až ho hostitel zobrazí
  (vrací `false`, další požadavek ho nahradí). Textura nebo barva, která neodpovídá žádné oblasti v `areas`, nic
  nezvýrazní a ve vývoji zaloguje varování (`false`).
- **Oblasti podle textury (#243):** oblasti patří textuře, k níž je CSV. Hostitel s přepínačem textur (detail modelu,
  kvíz) předá `activeTextureId` (`null` = hlavní textura) a seznam nabídne jen oblasti zobrazené textury – hlavní
  textura bez oblastí žádné, a panel to napíše (MOD-039); přepnutí textury zruší výběr oblasti jiné textury
  (`onAreaSelect(null)`). Hostitel bez přepínače (kapitola) `activeTextureId` vynechá: nabídnou se všechny oblasti a
  vybraná se zvýrazní na hlavní textuře. `highlightArea` hledá ve všech oblastech.
- **Výběr vs. tažení (#242):** klik vybírá oblast jen bez tažení – posun ukazatele mezi stiskem a klikem nejvýš
  `CLICK_DRAG_THRESHOLD_PX` (5 px). Otáčení modelu tažením výběr nikdy nemění; klik mimo model nebo na barvu, která
  není oblastí zobrazené textury, výběr ponechá (a `onAreaSelect` nevolá). Zrušit výběr jde jen tlačítkem „Zrušit
  výběr oblasti“ v řádku výběru (nebo přepnutím textury).
- **Seznam oblastí** (`AreaList`: ARIA 1.2 combobox nad stále otevřeným listboxem) je na nativních prvcích, bez nového
  singletonu `@mish/ui` na routě se scénou: psaní filtruje bez ohledu na velikost písmen a diakritiku a ohlásí počet,
  ↓/↑ mění aktivní volbu (`aria-activedescendant`, fokus zůstává v textovém poli), Enter vybere, Escape smaže hledání.
  Oblasti z víc textur mají nadpisy podle textur. Kvíz seznam oblastí nemá.

## Režim prohlížení a režim kvízu (#546)

`mode` určuje, co hostitel smí předat:

- **`explore`** (výchozí, lze vynechat): oblasti se jmenují názvy. Čtečka kapitol, editor kapitoly s náhledem pro
  studenty, detail modelu, náhled ve formuláři modelu i editor kvízu (autor názvy vidí; používá `highlightOn="shown"`
  a `areaList="hidden"`).
- **`quiz`**: otázka na texturu a její výsledek (`fromQuizModel`). Oblasti mají jen barvu a písmeno (`QuizArea`),
  zvýraznění se kreslí na textuře otázky a seznam oblastí není. `areaCallouts`, `areaList`, `highlightOn`, `textures`,
  `onTextureChange`, `modelName`, `orientation` ani `poster` typ nepřijme. Oblasti kvízu (`quizArea: true`) nepřijme
  režim `explore`, takže kvíz, který `mode` zapomene, se nepřeloží. Co se dovnitř dostane i tak (názvy u oblastí, tyto props), viewer zahodí, takže se
  žádný název nedostane na stránku ani do `onAreaSelect` (MOD-040).

## Panel „Textura a oblasti“ a řádek výběru (#668)

- **Panel** (`SpecimenPanel`, vlevo nahoře): pole textury (`TextureList`, jen hostitel s `textures` +
  `onTextureChange`), v názvu textury počet jejích oblastí, a pod ním seznam oblastí. `areaList="shown"` (výchozí): na
  scéně široké aspoň 50 rem od začátku otevřený; `"collapsible"` (kapitola): zavřený; `"hidden"` (editor kvízu i kvíz): oblasti v něm
  nejsou. O tom, zda je od začátku otevřený, se rozhodne jednou: změna velikosti ani otočení ho samy neotevřou ani
  nezavřou a volba člověka platí v každém rozložení (#830, `useSpecimenPanel`). Seznam se posune k vybrané oblasti. V nízké scéně
  se zmenšuje jen seznam (aspoň asi dvě oblasti) a posouvá se sám; kde se nevejde ani to, posune se panel, ale pole hledání s fokusem zůstane vidět
  (`showOption`). Možnost, na které je klávesnice, je vždy vidět i v okně nižším než scéna: stránka se posune jen o tolik,
  kolik chybí (`useAreaListKeys`; příběh `AreaListLowWindow` se štítkem `area-keys` to projde skutečnými klávesami).
- **Panel a „Vzhled“** jsou otevřené spolu jen tam, kde je levý sloupec vysoký aspoň 30 rem (`railHoldsBoth`); jinak,
  a na telefonu vždy, otevření jednoho zavře druhý. Když místo ubude, jeden se jen schová (`aside`, `useStageLayout`):
  zůstane ten s fokusem, jinak ten, který člověk otevřel; schovaný se s místem vrátí, dokud člověk žádný neotevře ani
  nezavře.
- **Řádek výběru** (`SelectionRow`, ve scéně dole, i na celé obrazovce): barva, název, „Zaměřit oblast“ a „Zrušit výběr
  oblasti“ (tlačítka drží pohromadě na konci řádku); bez přepínače textur i název textury. Od začátku je to pojmenovaná
  skupina „Výběr“. Je jediným `role="status"` o výběru. Ve scéně si místo vedle panelu
  ovládání kamery hlídá `useRailRoom` (`--row-end`, `--row-bottom`).
- **Telefon (pod 40 rem):** pod modelem stojí tlačítka „Textura modelu: …“ a „Oblasti modelu · N“, „Vzhled“ a ovládání.
  Po výběru se oddíl zavře a fokus přejde na řádek. Pořadí v DOM odpovídá obrazovce; plátno se při změně rozložení
  nevytváří znovu. V celé obrazovce vyjíždí otevřený oddíl nebo „Vzhled“ zdola přes nejvýš polovinu modelu.
- **Escape** zavře otevřený panel, teprve další ukončí náhradní celou obrazovku: z panelu se fokus vrátí na jeho
  tlačítko, odjinud (plátno, řádek) zůstane. V celé obrazovce z Fullscreen API si Escape bere prohlížeč sám.

## Ovládací panel (#268)

- **Kolem čeho se otáčí:** myš, šipky i tlačítka otáčejí kolem téhož bodu uprostřed záběru (`controls.target`).
  Po načtení a po pohledech (kostka, P/B/H/Z, R) je to střed modelu, po zaměření oblasti bod na oblasti, posun a zoom
  kolečkem k ukazateli ho přesunou. Model vložený do scény (nový i ten, který
  zůstal v paměti) stojí ve svém středu a ve
  vzdálenosti, ze které je vidět celý, hned a bez letu (`CameraRig.place`, #835): klávesa nebo stisk, když se objeví,
  tak nenechá kameru otáčet kolem jiného bodu ani stát příliš blízko.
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
  (`viewGeneration`, `userTakesCamera` v `CameraRig`, `src/scene/CameraRig.ts`, kde jsou i lety, ořezové roviny
  a vazba klávesnice a gest). S `prefers-reduced-motion` předvolby i výchozí pohled skočí na místo bez letu.
- **Celá obrazovka** je Fullscreen API nad jedním prvkem (`data-fullscreen-root`), který drží scénu, nápovědu
  (skrytý popis plátna i panel „?“, #452) a oznámení prohlížeče; kde API chybí nebo je odmítnuto (iPhone Safari, iframe), prvek překryje okno
  (`data-fullscreen="fallback"`): zbytek stránky je `inert` a neroluje, Escape ji opustí (ne ten, který už spotřeboval
  tooltip nebo vnitřní prvek). Nezdařené opuštění nativního režimu jen zaloguje varování. Stavové oblasti
  (`role="status"`: průběh načítání, dostupnost, řádek výběru) jsou uvnitř scény, takže zazní jednou v obou režimech.
  Oznámení
  (chyba, zrušení, nedostupnost, se „Zkusit znovu“) stojí nad scénou, i v celé obrazovce (#614, tam nejvýš přes
  polovinu výšky), takže jsou vidět bez rolování a nic nezakrývají; v DOM jsou před scénou. Není-li aktivní model
  vykreslený, jsou výběry, „Vzhled“ a kostka pohledů skryté (`inert`), ovládání kamery vypnuté a fokus z nich přejde
  na „Zkusit znovu“, bez něj na scénu; celá obrazovka funguje dál. Po chybě jen textury model i nástroje zůstávají
  (oznámení o textuře se ukáže, až je model vykreslený).
  **Obsah hostitele v celé obrazovce** (#613, písmena kvízu): `fullscreenContent` se vykreslí jen v celé obrazovce,
  v `data-fullscreen-root` vedle scény (na výšku pod ní), vlastní sloupec nebo řádek, který sám roluje, takže
  nezakrývá panely, nápovědu ani řádek výběru; klávesy scény v něm neplatí. Hostitel drží jedinou kopii ovládacích
  prvků: podle `onFullscreenChange` (`true` / `false`, i když prohlížeč v celé obrazovce zmizí) ji mezitím ze stránky
  vyjme. Zmizí-li obsah s fokusem, fokus přejde na scénu.
  **Známé omezení:** toasty shellu jsou
  mimo – v náhradním režimu je `inert` umlčí, v nativním nejsou vidět; ukážou se po opuštění celé obrazovky.

## Ovládání ve scéně (VUI)

Uživatel chtěl ovládání přímo v 3D scéně, aby bylo i na celé obrazovce, a pohledy podle os místo slov „zepředu,
shora“ (co je „nahoře“, záleží na tom, jak model leží v XYZ).

- **Vlevo nahoře** je panel „Textura a oblasti“ (výše). Pole textury je `SearchCombobox`; jeho otevřený seznam leží
  v horní vrstvě (`popover`), takže ho scéna neořízne. Bez WebGL 2 jsou pole, seznam a řádek obyčejné prvky pod
  hlášením.
- **Vzhled** (průhlednost zvýraznění, u hostitele s přepínačem textur „Textura oblastí“ – #455, a pozadí: výchozí, nebo barva) má vlastní sbalený panel pod panelem textur a oblastí (`AppearancePanel`, tlačítko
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

- **Kvíz: nikdy.** V režimu `quiz` prop `areaCallouts` typ nepřijme; při něm i při `highlightOn="shown"` se popisky
  nevykreslí, nepočítají se kotvy a přepínač se nenabídne, i když se hodnota přesto dostane dovnitř (MOD-024).
  `apps/quizzes` prop nepředává vůbec.
- Nejvýše 12 popisků: vybraná oblast má přednost, pak největší povrch. Oblast, kterou z aktuálního pohledu není vidět
  (odvrácená, za jiným povrchem modelu) nebo z níž je vidět jen proužek, popisek nemá a uvolní místo další v pořadí
  (MOD-025).
- **Bod uprostřed viditelné části oblasti (#453).** Když se kamera zastaví (po 120 ms klidu, nejvýše 4× za sekundu,
  `REST_MS`, `PASS_INTERVAL_MS`; v klidu je i kamera, kterou tlumení OrbitControls ještě posouvá o zlomky pixelu – nic,
  co popisky ukazují, se od posledního pohybu neposunulo o 0,1 CSS px, `REST_PX`; po puštění myši tak přijde průchod
  za 0,55–0,72 s, ne až po 2,5 s, kdy tlumení skončí), scéna vykreslí **průchod ID oblastí** (`AreaIdPass`, viz níže): v každém pixelu číslo
  oblasti, kterou tam povrch ukazuje, a vzdálenost povrchu od kamery. Pro každou viditelnou oblast se najde pixel
  nejdál od okraje její viditelné části (vzdálenostní transformace, `areaRegions.ts`) a bod popisku jde tam; oblast,
  jejíž nejhlubší pixel je blíž okraji než 4 CSS px (`MIN_REGION_RADIUS_PX`), je proužek a popisek nemá – kromě vybrané oblasti, která popisek drží, dokud je z ní vidět aspoň pixel. Z hloubky se
  pixel převede zpět na bod povrchu modelu, takže **při otáčení bod drží své místo na povrchu** (promítá se s pohybující
  se kamerou, neklouže) a nový výpočet přijde až v klidu; oblast, kterou průchod v klidu neviděl, zůstane při pohybu
  skrytá, oblast tehdy odvrácená se při pohybu ukáže u své kotvy. Průchod nahradil test zakrytí jednoho bodu
  (`DepthProbe`): co je za jiným povrchem, prostě nemá pixel. Bez něj (chybí obraz indexů, WebGL čtení selže,
  neodpoví do 1,5 s / 3 s) rozhodují kotvy a nic se neskryje. Vrstva popisků má `data-settled="true"`, když body
  pocházejí z průchodu právě zobrazeného pohledu.
- **Kotvy uvnitř oblasti (#453)** platí před prvním průchodem, při pohybu pro oblasti, které průchod neviděl, a bez
  průchodu. Trojúhelník patří oblasti své vlastní barvy (většina ze čtyř vzorků uvnitř trojúhelníku; „žádná oblast“
  soutěží také, remízu rozhoduje těžiště), ne podle dřívějšího pravidla „dva ze čtyř rohů“, které bralo okrajové
  trojúhelníky ležící většinou mimo oblast; oblast menší než trojúhelník dostane trojúhelníky, které ji ukazují
  aspoň jedním vzorkem. Hlavní kotva je bod největší části nejdál od okraje oblasti (vzdálenost po povrchu od hran,
  které má jen jeden trojúhelník části; z téměř nejhlubších ten nejblíž těžišti), ne bod nejblíž těžišti, který na
  zakřivené nebo konkávní oblasti leží na okraji. Až 7 náhradních míst (`ALTERNATIVE_ANCHORS`) se rozprostře jen
  po hlubokém vnitřku (aspoň polovina největší hloubky, `DEEP_SHARE`), takže prstenec i trubice mají kandidáta na
  každé straně a žádný na okraji. Popisek použije hlavní kotvu, dokud míří ke kameře (kosinus ≥ `GOOD_FACING` = 0,35),
  jinak nejvíce přivrácené místo – **bez hystereze**: jakmile hlavní kotva míří ke kameře znovu, popisek se na ni vrátí.
- Popisky se ukážou podle kotev hned, před první odpovědí průchodu.
- **Jeden vzhled s úvodní stránkou (#302).** Bod, svislá čára a štítek jsou sdílená komponenta `StageCallout`
  (`@mish/ui/stage-callout`, `packages/ui/src/patterns/StageCallout/`; štítek mimo model, #454, ji použije beze svislé
  čáry a se šikmou čarou vrstvy; v návrhovém systému, ne ve vieweru, aby ji úvodní
  stránka dostala bez `three` a vzdálené aplikace přes sdílený host-only singleton `@mish/ui`);
  `StageView` ve shellu ji používá beze změny vzhledu. Štítek je tmavý (`--mish-color-stage-strong`, bílý text,
  AA v obou režimech podle dvojic tokenů), bod má barvu oblasti (`--callout-dot`) a na světlém pozadí scény mají bod
  i čára tenký tmavý okraj (`--callout-halo`), aby bílá čára nezmizela. Vybraná oblast má tučný štítek se dvěma
  kroužky a tlustší čáru; najetí přidá kroužek.
- **Štítky mimo model (#454).** V klidu (s průchodem ID oblastí) jde štítek **mimo obrys modelu**, kde se vejde, a se
  svým bodem ho spojí **rovná šikmá čára** (od středu bodu ke středu hrany štítku přivrácené k bodu). Obrys je maska
  pokrytí z průchodu (každý pixel, kde je model, s oblastí i bez ní; `scene/calloutOutline.ts`: `outlineOf`,
  `maskOutline` – pro každý řádek a sloupec obrazu nejlevější/nejpravější a nejvyšší/nejnižší pixel modelu). Štítek
  zkouší místa vlevo, vpravo, nad a pod modelem: v úrovni bodu a pak po půl štítku oběma směry, za nejzazším pixelem
  modelu v řádcích (sloupcích) štítku s mezerou a ještě jednou mezerou, aby čára byla vidět – tedy mimo model, ať má
  jakýkoli tvar. **Bližší polovina:** na stranu S smí štítek jen tehdy, když jeho bod leží v polovině modelu přivrácené
  k S, měřeno na rozsahu modelu přes bod (jeho řádek pro vlevo/vpravo, sloupec pro nahoru/dolů) s tolerancí 15 % toho
  rozsahu (`NEAR_HALF`) – čára tak nikdy nevede ven přes vzdálený okraj napříč celým modelem. Vyhraje nejbližší: cesta ven z modelu plus dvakrát posun podél jeho strany (čára spíš vodorovná či
  svislá než strmá napříč modelem), místo vedle modelu před místem nad/pod ním při skoro shodě (×1,25) a strana, kterou
  štítek měl minule, před jinou (×0,8 – při otáčení nepřeskakuje). Místo musí být celé v plátně s okraji, mimo ovládání
  nad plátnem (`data-callout-obstacle`, u štítku mimo model vždy, ne jen přednostně), nepřekrývat jiný štítek, bod ani
  čáru, jeho čára nesmí křížit jinou čáru, vést přes jiný štítek ani blízko cizího bodu; štítky se tak samy řadí podél
  strany modelu ve stejném pořadí jako jejich body. **Při pohybu kamery** obrys není (platí jen pro pohled průchodu):
  štítek, který byl mimo model, sleduje svůj bod se stejným posunem bez nového rozložení, dokud je to místo volné;
  nové rozložení přijde v klidu. Kde se štítek mimo model nevejde nebo bod neleží v polovině modelu u žádné volné strany
  (na telefonu 320 px třeba čepička, nad kterou je levý panel), zůstane u bodu jako dřív – se svislou čarou, podle
  pravidel níže; na telefonu bývá mimo model jen část štítků, podle pohledu. Šikmé čáry kreslí vrstva popisků (SVG pod
  body a štítky, bez ukazatele, s plynulým objevením jako štítky – jen bez `prefers-reduced-motion`; ve vynucených
  barvách `CanvasText`); štítek mimo model vykreslí `StageCallout` bez svislé čáry (`line={false}`, výchozí `true`, takže
  úvodní stránka se nemění). Prvek popisku má `data-outside` (strana), čára `data-leader` (klíč oblasti).
- Rozložení štítků je čistá funkce `layoutCallouts` (`scene/calloutLayout.ts`, v chunku na požádání, přichází se
  snímkem bodů `CalloutFrame.layout`): bez místa mimo model je štítek hned u svého bodu, **nad ním
  nebo pod ním** (nejdřív nad, jako na úvodní stránce), napravo nebo nalevo od čáry (podle toho, kde je víc místa);
  u okraje plátna se mírně posune dovnitř, čára zůstane v bodě. Štítky se nepřekrývají, nestojí na cizím bodu ani čáře
  a jsou uvnitř plátna; v davu se štítek posune o výšku štítku dál (delší čára, nejvýše 3×). Komu se místo nenajde,
  vypadne (nejnižší priorita; vybraná oblast a největší plochy mají přednost). Delší název se zkrátí výpustkou. Vrstva
  je `aria-hidden`, štítky nejsou ve Tab pořadí; klik na štítek vybere oblast.
- Kotvy počítá worker (`kind: 'anchors'`, plus střední normála trojúhelníků kolem nich) a s nimi **obraz indexů oblastí**
  textury (`buildAreaIndex`: v každém pixelu masky číslo oblasti, 1 bajt na pixel, od 255 oblastí 2; větší maska se
  zmenší na nejvýše 4096 px na straně, `MAX_AREA_INDEX_SIDE`, takže keš drží nejvýše 16 MB, 32 MB od 255 oblastí); obojí se po
  dvojici (model, textura) kešuje, textury jednoho modelu se počítají po jedné a nezdržují první vykreslení. Bufery
  sítě i obraz indexů se předávají (transfer), ne kopírují. Bez WebGL2 nebo při chybě scény popisky nejsou;
  `prefers-reduced-motion` = bez animace.

### Průchod ID oblastí (`AreaIdPass`, #453) – znovupoužitelné API

Pro #453 a navazující #454 (popisky mimo obrys modelu) a #455 (textura částí přes hlavní texturu):

- **Načítá se na požádání:** sledování bodů (`CalloutTracker`), průchod (`AreaIdPass`, `areaRegions`) a od #454
  i rozložení štítků s obrysem modelu (`calloutLayout`, `calloutOutline`) jsou v chunku
  `scene/calloutRuntime.ts`, který scéna stáhne (`import()`) až s výpočtem kotev, tedy jen se zapnutými popisky
  (7,6 kB gzip; hlavní chunk prohlížeče se tím o 0,8 kB zmenšil); kvízy a scéna bez popisků ho nestahují. Vrstva popisků
  v hlavním chunku má jen typy a výchozí rozměry (`calloutMetrics.ts`), rozložení dostává s každým snímkem. Kód pro
  #455 patří tam (nebo do dalšího chunku na
  požádání), ne do hlavního chunku prohlížeče – řádek scény má rozpočet 250 kB (MF-01 takový chunk připouští, když ho
  načítá jen sdílený chunk `@mish/3d-viewer`, `loadedFrom` v mapě chunků).

- `new AreaIdPass(renderer, { maxPixels? })`, `setLayers([{ index: AreaIndexImage, sampling }])` – jedna vrstva na
  texturu oblastí (GPU textura `R8`/`RG8`, nejbližší texel, stejné `flipY` a opakování (i zrcadlené a transformace textury)
  jako materiál modelu; obraz
  větší než `renderer.capabilities.maxTextureSize` se zmenší, `fitAreaIndex`, jinak by ho GPU odmítlo a celý model by
  vyšel jako „bez oblasti“);
  `run(camera, root, { width, height })` → `AreaIdResult | null`; `dispose()` uvolní cíl vykreslení, textury
  i materiály (volá ho scéna při vypnutí popisků, jejich výměně a odchodu).
- Průchod vykreslí model (jen `root`, bez pozadí) jednoduchým shaderem do `WebGLRenderTarget`: R + 256·G = číslo
  oblasti (0 pozadí, `NO_AREA_ID` 0xFFFF povrch bez oblasti), B·256 + A = lineární hloubka mezi `near` a `far`.
  Čtení je asynchronní (`readRenderTargetPixelsAsync`, jinak synchronní), limit 1,5 s.
- **Meze průchodu:** materiál průchodu dostanou jen viditelné `Mesh` pod `root` (vlastní `side` zůstane, morph
  targety a skinning se nepoužijí – modely jsou statické skeny). `Line`, `LineSegments`, `Points` a `Sprite` by se do
  obrazu vykreslily svým vlastním materiálem (nesmyslná čísla oblastí): pod `root` nepatří, nebo je volající před
  `run` skryje. `InstancedMesh` se vykreslí bez instancí (jen geometrie jednou, s maticí objektu). Při pohybu kamery se
  bod viděné oblasti jen promítá a zakrytí se netestuje: do dalšího klidu může stát na části, která ho zakryla.
- Obraz je velký jako plátno v CSS px do `MAX_PASS_PIXELS` (640 × 400 = 256 000 px), větší plátno se zmenší
  (`passSize`); souřadnice i poloměry výsledku jsou pak v CSS px.
- `AreaIdResult`: `layers[i].image` (`ids`, `depth`, řádky shora), `layers[i].regions` (`VisibleRegion`: počet pixelů,
  ohraničení, nejhlubší pixel a jeho vzdálenost od okraje), `camera` (matice průchodu), `timings`.
  Pomocníci: `visibleAreas(result, minRadius, keep)` (oblasti s bodem v CSS px, bodem na povrchu a normálou; `keep` –
  vybraná oblast – se proužkem neskryje),
  `covered(result, x, y)` (maska pokrytí modelem; obrys pro #454 z ní dělá `outlineOf` v `calloutOutline.ts` a
  `visibleAreas` chunku na požádání ho přidá k odpovědi průchodu jako `outline`), `unproject` a `surfaceNormal` z `areaRegions.ts`
  (pixel → bod povrchu a normála) a `distanceToEdge` (vzdálenost od okraje vlastního regionu, okraj obrazu je okraj).
- Hlavní vlákno: dekódování a tři lineární průchody obrazem. Měřeno (`scripts/area-id-bench.mjs` nad sestaveným
  Storybookem, příběh `Viewer/AreaIdPassCost`: koule s 200 000 trojúhelníky; medián 12 běhů, Chromium):

  | plátno      | obraz     | GPU (Apple M4 Pro) | SwiftShader | z toho analýza |
  | ----------- | --------- | ------------------ | ----------- | -------------- |
  | 400 × 300   | 400 × 300 | 7 ms               | 18 ms       | 2 ms           |
  | 1280 × 720  | plný      | 18 ms              | 29 ms       | 12 ms          |
  | 1280 × 720  | 674 × 379 | 9 ms               | 19 ms       | 3 ms           |
  | 1920 × 1080 | plný      | 35 ms              | 45 ms       | 27 ms          |
  | 1920 × 1080 | 674 × 379 | 9 ms               | 19 ms       | 3 ms           |

  Ve vieweru (příběh `AreaCalloutsDotInside`, plátno 446 × 364 až 1886 × 1414) trvá průchod od spuštění po odpověď
  na GPU 16–22 ms (medián). Na SwiftShaderu u plátna 1886 × 1414 čeká asynchronní čtení až za snímky hlavní scény,
  které software kreslí přes 100 ms každý (medián 232 ms) – vlastní práce průchodu je i tam do 20 ms.

- Ověření v prohlížeči: příběh `AreaCalloutsDotInside` (koule s `fixtures/sample_bands.png`: čepička, prstenec
  rovníku, oblast rozdělená na dvě části) se štítkem `dot-inside`: test-runner model otočí do šesti pohledů a na
  snímku plátna ověří, že pixely kolem každého bodu mají barvu jeho oblasti (snímky v `dist/dot-inside/`).
- Štítky mimo model (#454): příběhy `AreaCalloutsOutside` (široké plátno) a `AreaCalloutsOutsidePhone` (320 px) se
  štítkem `callouts-outside`: hra ověří, že šikmá čára vede od středu bodu na hranu štítku a takový štítek svislou čáru
  nemá (na širokém plátně je mimo model aspoň jeden štítek); test-runner ze tří pohledů ověří, že pod štítkem mimo model
  není ani pixel modelu a že šikmá čára nevede přes model dál než 65 % jeho rozsahu v ose své strany (+ 4 px; 50 % +
  15 % tolerance pravidla bližší poloviny). Model jsou pixely, které se změní, když se skryje plátno (snímek bez
  popisků a ovládání proti snímku i bez plátna) – nic se nepředpokládá o pozadí scény. Snímky v
  `dist/callouts-outside/`, v názvu počet štítků mimo model.

## Textura oblastí přes hlavní texturu (#455)

Textura oblastí (částí) je malovaná na bílém: mimo barevné oblasti je model bílý. Volba **„Textura oblastí“** v panelu
Vzhled (nativní `select` s popiskem, za posuvníkem průhlednosti) má dva režimy: **„Tak, jak je“** (výchozí,
`as-is`) a **„Průhledná proti hlavní textuře“** (`over-main`): kde textura oblastí žádnou oblast nemá, je vidět hlavní
textura, takže barevné oblasti leží na skutečném povrchu. Volba se pamatuje v `localStorage`
(`mish.viewer.parts-texture`: `over-main` / `as-is`; nedostupné úložiště volbu jen nepamatuje). MOD-035.

- **Kde je nabídnutá:** jen u hostitele s přepínačem textur, který má hlavní texturu i aspoň jednu texturu oblastí
  a nějaké oblasti z CSV (detail modelu; `partsTextureAllowed` v `src/react/partsTexture.ts`). **Kvíz nikdy** (`mode="quiz"` nebo
  `highlightOn="shown"`): volba se nenabídne a scéna dostane `as-is`, i když je zapamatované `over-main`. Kapitola
  (bez přepínače textur) ji také nemá. Bez WebGL 2 není panel Vzhled vůbec.
- **Krytí oblastí (premultiplikované):** při první volbě „Průhledná“ se zobrazená textura oblastí jednou
  proklíčuje ve workeru zvýraznění (`kind: 'parts-cover'`, `src/scene/partsKey.ts`; obrázek tam jde jako
  `ImageBitmap` a čte se na `OffscreenCanvas`, kde ho worker přečíst neumí, pošle se jako bajty – hlavní vlákno ho jen
  zkopíruje) do textury RGBA: alfa = krytí oblastí (0 = bez oblasti, 1 = oblast), rgb = barva × krytí (v lineárním
  světle, uložená v sRGB). Ta nahradí mapu materiálu a GPU z ní udělá mipmapy. Než je hotová, je textura oblastí vidět
  tak, jak je. Shader (`onBeforeCompile`, `src/scene/partsBlend.ts`) kreslí `rgb + (1 − a) · hlavní textura`;
  „Tak, jak je“ je mapa beze změny (uniform vypnutý), přepnutí režimu je jen změna mapy a uniformu – shader se
  kompiluje jednou. Prolíná se jen materiál, jehož mapa je zobrazená textura oblastí; hlavní textura, zvýraznění
  vybrané oblasti (kreslí se na hlavní texturu jako dosud, v obou režimech stejně) ani vlastní mapa souboru se
  neprolínají. Scéna stav materiálů srovná po každé změně textury (přepnutí, zvýraznění a jeho zrušení, miniatura,
  znovu zobrazený model). Klik na model, zvýraznění a popisky čtou dál pixely textury oblastí (#251) – ty zůstávají
  původní; posuvník průhlednosti a zaměření oblasti fungují v obou režimech beze změny.
- **Bez lemu při každém zvětšení i zmenšení:** filtrování (bilineární i mipmapy) premultiplikované textury míchá
  oblast s „ničím“ (rgb 0, alfa 0), ne s bílou, a zbytek doplní hlavní textura – bílá mezi oblastmi se do okraje
  nepřimíchá na žádné úrovni detailu. (Klíčování filtrovaného vzorku v shaderu, verze před review, nechávalo při
  zmenšení světlou linku: mipmapa textury oblastí už bílou s barvou smíchala.)
- **Odmíchání k barvám z CSV** (`premultiplyParts`, `PARTS_UNMIX`; QA #455: bledá linka a tečky JPEG, review r4:
  bledé oblasti průsvitné u okraje). Textura oblastí má své CSV (`#barva;Název`), takže známe barvy oblastí; scéna
  je bere od hostitele (`getAreas`, barvy oblastí té textury) a posílá workeru. Texel je to, co malování a JPEG
  udělaly z barev oblastí a bílé, smíchané v sRGB (canvas i JPEG míchají tam). Každý texel zvlášť se vysvětlí
  nejlevněji (čtverec vzdálenosti v sRGB) jako:
  - **barva oblasti A sama** do vzdálenosti `full` = 0,2 (šum JPEG uvnitř oblasti): A s alfou 1 – uvnitř bledé oblasti
    (`#aed8e6`, `#8e9fe7`, `#87ffc2`) tak hlavní textura nikdy neprosvítá;
  - **směs A s bílou**, `c = t · A + (1 − t) · bílá` (`t` nejmenšími čtverci, A s nejbližší přímkou od bílé; navíc
    `mix`² = 0,08², směs je vzácnější než oblast); do `noise` = 0,12 od A po přímce je to A;
  - **dvě oblasti vedle sebe**, `t₁ · A₁ + t₂ · A₂` (dvě nejbližší přímky; navíc 2 · `mix`²): texel na hraně červené
    a modré je zčásti červený a zčásti modrý, kryje celý a nikdy není třetí barvou z CSV (fialovou).
    Přímka i rovina „sedí“ do `fit` = 0,06, nebo 0,25 × vzdálenost texelu od bílé. Méně než `min` = 0,2 oblasti je bez
    oblasti (tečky a slabé „zvonění“ JPEG v bílé – bez hledání sousedů). Texel mimo všechny přímky (barva žádné oblasti)
    zůstane, jak je, jen když je tmavý (nejtmavší kanál ≤ `stroke` = 0,4: čára kreslená rukou), jinak je bez oblasti
    (na femuru jsou to jen okraje JPEG, které by byly světlé tečky). Barva z CSV blízko bílé (klíč ji bere jako bílou)
    nemá přímku od bílé: její oblast je bez oblasti. Krytí je `t` (u dvou oblastí `t₁ + t₂`) a barva A (premultiplikovaná
    v lineárním světle).
    Okraj oblasti může vypadat jako jiná, bledší barva z CSV (žlutozelená smíchaná s bílou je blízko bledě žluté
    `#e7e592`, modrá s bílou může být přesně bledě modrá `#8e9fe7`, JPEG okraj zelené `#2da84a` bledě zelená `#87ffc2`)
    nebo jako směs tmavší (JPEG okraj bledé oblasti ztmaví a odbarví). Proto po texelech zvlášť ještě:
  - **okraj tmavší oblasti:** nejvýš `reach` = 2 texely jedné barvy v řádku nebo sloupci mezi bílou (texel s krytím
    pod ½) a tmavší oblastí, od které je ta barva světlejší (do dvojnásobku úhlu `angle` od její přímky; dva texely té
    oblasti s krytím ≥ 0,9 – ne jeden JPEG ztmavený texel bledé oblasti), jsou okraj té oblasti: tolik jí, kolik
    texel má po její přímce;
  - **barvy kolem:** texel, který není jistě (do `sure` = 0,05) barvou oblasti, nebo jeho barvu nemá jistě žádný jiný
    texel kolem, se vysvětlí znovu jen barvami, které mají jistě texely do `reach` = 2 texelů kolem něj;
  - **šev s bledší barvou:** texel zčásti barvy A a zčásti bílé vedle jistých texelů bledší barvy na přímce A (bledě
    modrá oblast vedle modré) je zčásti A a zčásti ta bledší barva, ne bílá: šev kryje celý.
    Na femuru to ubere bloudivé texely (barva, kterou do 3 texelů nemá žádný plný texel) z 8 396 na 1 592 ze 4,3 mil.
    (s krytím nad ½ na 233); tmavomodré tečky na okraji bledě modré oblasti a bledě fialové na okraji purpurové zmizí.
    Barvy se kešují (2^18 položek), na texel je to O(počet barev). 4096² femur ~0,3 s, umělé nejhorší případy
    0,3–1 s (náhodná barva v každém texelu ~1,4–1,8 s) – ve workeru, scéna mezitím ukazuje texturu tak, jak je.
- **Bez CSV nebo s cizím CSV:** bez barev oblastí se textura neklíčuje (`no-palette`), a když paleta nevysvětlí ani
  polovinu texelů, které bílý klíč (`PARTS_KEY`, `partsCoverage`: nejtmavší kanál < 0,82 nebo sytost ≥ 0,16) bere jako
  oblast, CSV k textuře nepatří (`palette-mismatch`). Obojí platí jen pro tu jednu texturu oblastí (toho modelu):
  zůstane, jak je, režim scény se nemění a jiná textura oblastí s CSV se dál prolíná (bezpečnější než hádat oblasti
  bez barev – starý klíč bez palety nechával lem). Volba u takové textury ukazuje „Tak, jak je“, možnost „Průhledná“ je
  zakázaná a pod ní je poznámka (`role="status"`, `aria-describedby`): „Průhledná proti hlavní textuře u této textury
  oblastí nejde, zobrazuje se tak, jak je.“ Textura bez oblastí v CSV se pozná hned (bez klíčování), cizí CSV až po klíčování
  (`onPartsUnavailable`; prohlížeč si to pamatuje do konce návštěvy pro model, texturu a barvy jejího CSV – upravené
  CSV, třeba v náhledu formuláře, se klíčuje znovu, prolnutí klíčuje texturu znovu, když se její barvy změní). Zakázaná možnost místo volby, která se sama vrátí:
  uživatel vidí předem, že u této textury nejde, a uložená volba (`over-main`) zůstane, takže jiná textura oblastí
  nebo další návštěva ji zase použije. Volba se nenabídne vůbec, když hostitel nemá žádné oblasti.
- **Chyby:** nenačtený kód prolnutí, nepovedené klíčování (jiné než `no-palette`, `palette-mismatch`), klíčování bez odpovědi do `PARTS_TIMEOUT_MS` (= 15 s jako
  `MASK_TIMEOUT_MS` zvýraznění) nebo chyba kompilace našeho shaderu (`renderer.debug.onShaderError`, předchozí
  obsluha se volá dál a vrací se při `dispose`; chyba jiného programu prolnutí nevypne; materiály se vrátí na běžný
  shader) vrátí scénu na „Tak, jak je“ a volba to ukáže i s poznámkou „Průhlednou texturu oblastí se nepodařilo
  zobrazit, zobrazuje se tak, jak je.“ (`onPartsAsIs`); uložená volba zůstane. Nová volba to zkusí znovu po nenačteném kódu nebo klíčování; po chybě shaderu zůstane
  prolnutí v této scéně vypnuté a nová volba hned znovu skončí na „Tak, jak je“ s toutéž poznámkou. Výsledek klíčování, které už neplatí (režim se mezitím přepnul tam a zpět), se zahodí – platí jen poslední.
- **Known limitations** (review r5, not fixed):
  - With a large palette and a low JPEG quality, faint ringing 3–6 px outside a saturated edge can be explained as
    20–50 % of a pale palette colour (the femur CSV has pale complements of its reds, blues and magentas). It is past
    `reach`, so no sure colour corrects it, and above `min`, so it is drawn: a faint light speck over a dark main
    texture (near-white on white, so invisible, as it is). For example, with a red disc at q60 there are 9 such texels
    with its own colour as the palette and 128 with the femur palette; at q90 there are 0 and 12.
  - Very pale palette colours (less than about 0.25 from white) over-snap: `noise` and `full` are absolute, so for
    colours such as `#fafad2` or `#e0ffe0` the edge is hard and about 1 px fat, and near-white noise can give a few
    full-coverage specks. No femur colour is that pale. Scaling `noise` and `full` with the colour's distance from white
    (for example `min(0.12, 0.3·|A|)`) would fix it.
- **Kdo krytí vlastní:** prolnutí. Krytí si drží své bajty (4 B na texel, 64 MB u 4096²), takže jeho GPU kopii smí
  uvolnit kdokoli – model, když ho nahradí zvýraznění nebo hlavní textura (`isDisposableMap`), ztracený kontext WebGL
  – a three ho při dalším kreslení z bajtů nahraje znovu, bez nového klíčování. Zahodí ho (bajty i GPU kopii) jen
  prolnutí: jiná zvolená textura oblastí, návrat na „Tak, jak je“, odebraný nebo jiný model (scéna po odebrání i po zobrazení jiného modelu hned
  srovná), konec scény. Během zvýraznění i hlavní textury zůstává, takže zrušení výběru ani návrat z hlavní textury
  neklíčuje znovu a nebliká bílou.
- **Paměť:** hlavní textura je stažená vždy (zvýraznění čte její pixely), na GPU ale jde jen tehdy, když ji materiál
  ukazuje nebo s ní prolíná. Kód prolnutí (vlastní chunk na požádání, jako popisky) přijde až s prvním `over-main`.
  Dokud se kreslí krytí, GPU kopie textury oblastí se uvolní (obrázek zůstává pro klik a zvýraznění) – na GPU tedy
  režim navíc stojí jen hlavní texturu, v paměti stránky bajty krytí zvolené textury oblastí. Návrat na „Tak, jak je“
  krytí zahodí, mapou je zase textura oblastí (GPU ji nahraje znovu) a GPU kopie hlavní textury se uvolní, pokud ji
  žádný materiál neukazuje.
- Ověření v prohlížeči: příběhy `Viewer/PartsTexture/PartsTextureOverMain` (koule s `fixtures/sample_bands.png` přes
  `fixtures/sample_main.png`, tmavou šachovnici; textury 128², kreslené zvětšené) a `PartsTextureOverMainMinified`
  (totéž 2048², `sample_*_2k.png`, kreslené zmenšené přes mipmapy), `PartsTextureOverMainJpeg` a
  `…JpegMagnified` (pásy se žlutými, bledě modrým `#8e9fe7`, bledě zeleným `#87ffc2` a modrými terči nakreslené
  v prohlížeči na canvas a uložené jako JPEG kvality 0,6,
  2048² zmenšený a 256² zvětšený) se štítkem `parts-over-main`: test-runner vezme
  plátno „tak, jak je“, „průhledná“, se samotnou hlavní texturou a znovu „tak, jak je“ a ověří, že mezi oblastmi je
  hlavní textura, oblasti mají svou barvu, v prolnutí není jediný světlý pixel (lem) a každý pixel je směsí hlavní
  textury s barvou některé oblasti (bledý lem ani tečka JPEG nejsou; starý klíč tu dává 621 a 5 424 px), po vybrání
  a zrušení oblasti i po
  hlavní textuře a zpět je prolnutí stejné jako předtím a návrat obnoví původní obraz
  (snímky v `dist/parts-over-main/`; bledá oblast je světlá vlastní barvou i na okraji – každý kanál mezi její barvou
  a hlavní texturou –, to lem není). Odmíchání hlídá `partsKey.test.ts`, mj. na JPEG kvality 60 (jpeg-js): uvnitř
  bledých barev femuru žádný texel s alfou pod 0,9, chyba krytí na okraji, žádné tečky dál od oblasti, šev červené
  a modré bez fialové, okraj modré nikdy bledě modrý, bledě modrá vedle modré kryje celá.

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
