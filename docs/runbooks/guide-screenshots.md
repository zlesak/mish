# Guide screenshots (#488)

The pictures of the in-app guides (`apps/shell/public/docs/img` for the public guides, `apps/api/guides/img` for the
role guides) are captured from a running stack. They show the **docs dataset**: a realistic class with a real femur
scan, made for the pictures only. This runbook builds it on a fresh, dedicated stack and captures every shot.

What the dataset holds (`scripts/seed/docs-data.ts`):

- personas in the stack's test realm: teacher MUDr. Jana Horáková (`horakova`, owns everything), second teacher
  doc. MUDr. Petr Svoboda, Ph.D. (`svoboda`, co-owner of the course), admin Ing. Martin Král (`kral`), 12 students of
  the group "1. ročník VL – kruh 3" (Tereza Nováková, `novakova`, is the main one) and Adam Kučera (`kucera`) in no group;
- the model "Stehenní kost (femur)" with anatomical orientation, a description for students and two areas textures
  whose area names come from the CSVs of the asset folder;
- the course "Kosti dolní končetiny: stehenní kost", shared with the group: three chapters with subchapters, area links
  and an image; the distal chapter is a draft, the body chapter has one broken area link (the dashboard's "Vyžaduje
  pozornost");
- a practice quiz (all six question types, correct answers shown) and a timed test (one attempt, answers hidden);
- the class's reading, area selections and attempts with spread scores, backdated by 2–9 days so the heatmap, reach,
  question quality and study-impact panels pass their thresholds. Tereza is part-way through.

## What you need

- The femur asset folder (`femur.obj`, `femur.1001.jpg`, `femur.1001-parts1.{jpg,csv}`, `femur.1001-parts2.{jpg,csv}`).
  It is **not** in the repository and must never be copied into it, nor anything made from it. Point `MISH_DOCS_ASSETS`
  at it; without it the docs dataset and the model shots stop with a message.
- A password for the docs personas in `DOCS_PASSWORD` (at least 8 characters, any value; it exists only in that
  stack's realm). Do not write it into files.
- Node 24, Docker, Playwright's Chromium (`pnpm --filter @mish/e2e exec playwright install chromium`) and `cwebp`
  (`brew install webp`).

## Steps

1. **Fresh stack.** A dedicated slot with fresh volumes (the dataset is built once; a capture run adds Tereza's
   attempt and other small changes, so recapture on a new stack rather than an old one):

   ```sh
   COMPOSE_PROJECT_NAME=mishv1-e2e2 STATE_DIR=e2e/.stack2 E2E_PORT=9443 bash e2e/scripts/stack.sh up <version>
   ```

   See [local-stack.md](local-stack.md) and [e2e.md](e2e.md) for building the images and the slots.

2. **Personas.** Import them into the stack's test realm `mish` (never `master`), as `perf/k6/create-users.sh` does.
   The Keycloak admin password is in the stack's env file (`e2e/.stack2/stack.env`):

   ```sh
   KEYCLOAK_ADMIN_PASSWORD=… DOCS_PASSWORD=… scripts/seed/docs-personas.sh mishv1-e2e2-keycloak-1
   ```

   Existing users are skipped, so running it again is harmless.

3. **Dataset.** The same API calls as the staging seed, idempotent by name. It runs only on the docs slot of step 1:
   `COMPOSE_PROJECT_NAME=mishv1-e2e2`, `STATE_DIR=e2e/.stack2` and `--base-url https://localhost:9443`, all three set
   explicitly, with that slot's env file naming the same URL (`DOCS_STACK` in `scripts/seed/seed.ts`). Anything else,
   the default e2e slot or another local one included, is refused before the first request: the backdating writes
   into the slot's database (as the e2e heatmap steps do, `e2e/lib/stack-db.ts`).

   ```sh
   COMPOSE_PROJECT_NAME=mishv1-e2e2 STATE_DIR=e2e/.stack2 MISH_DOCS_ASSETS=… DOCS_PASSWORD=… \
     NODE_EXTRA_CA_CERTS=e2e/.stack2/ca.pem node scripts/seed/seed.ts --dataset docs --base-url https://localhost:9443
   ```

   `ca.pem` is the stack's certificate, written by `stack.sh up`; a stack started before that gets it with
   `docker exec mishv1-e2e2-nginx-1 cat /etc/nginx/ssl/fullchain.pem > e2e/.stack2/ca.pem`.

   A second run reuses everything and replays no student.

4. **Capture.** Every guide of `scripts/docs/screenshots.config.mjs`, in the config's order (the quiz guide runs first: Tereza's
   second attempt at the practice quiz is then the latest result in every later picture). With `--out` all pictures go to one directory to look at first;
   without it they go straight into the guides' image directories.

   ```sh
   MISH_DOCS_ASSETS=… DOCS_PASSWORD=… pnpm docs:screenshots --base https://localhost:9443 --out /tmp/guide-shots
   MISH_DOCS_ASSETS=… DOCS_PASSWORD=… pnpm docs:screenshots --base https://localhost:9443 --guide chapter-view,model-view   # some guides only
   ```

   Don't run the e2e suite on the docs stack before capturing: its warm-up adds "(e2e)" chapters, models and quizzes
   that would show in the teachers' lists. If it ran, start again from a fresh stack.

   **Only the docs stack.** The capture does not check what `--base` points at. On a stack with other data the
   pictures show that data (lists, the administrator's overview, people search, usage summary), and the run writes
   there too: it starts and submits quiz attempts as Tereza, records reading and generates a new join code for the
   docs group. Run it only on the fresh stack of step 1, never on one somebody works on. Look at every new picture
   before you commit it: the repository is public.

   The script converts each picture to WebP with `cwebp`. It prints `N shots taken, F failed, S skipped`; a failed shot
   leaves `FAILED-<guide>-<shot>.png` (what the page showed) in the output directory, skips the rest of its guide and
   makes the run exit 1.

5. **Check and copy.** Look at the pictures (femur shown, real names, no empty states), then capture again without
   `--out`, or copy them into the image directories. `apps/shell/tests/docs/screenshots.test.ts` checks that every image
   a guide names has a shot and every shot an image.

## When a shot breaks

The shots find elements by their Czech text (`packages/i18n/locales/cs`) and role. After a UI change, run the one guide
with `--guide`, look at its `FAILED-*.png` and adjust its steps in the config. Do not change product code for a shot
unless it needs a stable hook that is missing.
