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
světlém i tmavém režimu a reflow 320 px u všech příběhů.

```sh
pnpm build-storybook && node scripts/serve.mjs 6009 & pnpm test-storybook
```

## Rozpočet

`@mish/3d-viewer` + `three` + dekodér ≤ 250 kB gzip (docs/nfr.md, řádek scény). Rozpočty rout hlídá `e2e/specs/budgets.spec.ts` (MF-05).
