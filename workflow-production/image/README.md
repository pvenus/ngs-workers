# Workflow document worker: exact NPC preset

Self-contained Node 24+ candidate. Run `node --test`. A fixed localhost
client and a read-only watcher are included. There is no inbound server,
job poller or installed launch configuration.
A trusted one-shot caller may invoke `runPresetFromPath({dbPath,
officialRequestId,taskId,pds})` only for one explicitly approved official
request and one exact task. No fallback or selection of other work.

The worker only accepts `worker_type=document`, `task_type=npc.preset`,
pending task and planned run. The exact official request ID, canonical
payload SHA and planned task identity/input are revalidated under the SQLite
writer lock. A replacement requires its **exact same-run completed delete**
as its only dependency-readiness rule. Changing dependency to NULL or using
the wrong predecessor never authorizes a replacement. A truly new NPC has
the NULL predecessor that Planner recorded.

The deterministic preset consumes only existing official character fields
and the pinned registered defaults; no model, old NPC data, earlier
incarnation, worker-side PDS ownership claim, admit or prepare-create is used.
The injected `pds.publishExactPreset` receives exact typed metadata, canonical
preset artifact plus SHA and an optional predecessor result reference as data.
A missing predecessor result reference does not block a claim. Only PDS
can verify and enforce target absence at the storage boundary.
The old `/api/npcs/create-character` route requires context-bound
`GUARD.operation='create'` and legacy Filex generation preparation. It is
**not** used, and its checks must not be bypassed. A future trusted PDS
adapter must provide an atomic scoped create (including any internally
assigned incarnation) and authenticated durable readback, not make an
external persistent reservation. The bundled outbound client requires the independently configured PDS
capability and verified receipt. This package does not provide PDS authority.

A matching committed/verified normalized result must bind exact official
request, task, project, NPC, official SHA and artifact SHA. Only the claimed
preset row is then moved to completed with its opaque receipt ID. Completion
checks the selected task/run binding, not parent readiness again. All other
task and run rows are unchanged. No RS status calls. Uncertain or mismatched publication leaves
the task unresolved without automatic repeat. A future authorized
read-only reconciliation operation is separate.

Planner contract is the exact pair of modules from
`f24d23a3fef72ed74ca6e0d93cb34287229530b5` (see vendored checksums).
Preset registry is a read-only projection of `preset('3')`, `LABELS`
and `template()` from NGS `6c632e5`,
`local/services/npc_lifecycle/presets.py`,
SHA256 `a8fcde2c02e164d785deef0fadca942126a91d70a1d71c6cbdd5fe73a6ea3575`.
The vendored projection SHA256 is
`d7ffc2aaee8f57132761a6a8a7e17048713dcf35c8fbce0de09dcf3231b03c5b`.
The profile matches the empty noncombat registered v3 slots; category IDs
are derived from the new stable preset task identity, not old result IDs.

Future real process health identity is `document-worker` (60-second OPS
push only after an actual successful capability probe). No change to legacy
document worker, owner settings or operational registration.


## Exact operator modes

```sh
node cli.mjs --watch --db "$HOME/Workspaces/Workers/data/workflow-planner/workflow.sqlite"
node cli.mjs --execute --db "$HOME/Workspaces/Workers/data/workflow-planner/workflow.sqlite" \
  --official-request-id '<exact official ID>' --task-id '<exact preset task ID>'
```

The watcher opens the SQLite connection read-only, checks the fixed
`GET http://127.0.0.1:8030/v1/npcs/ownership/workflow-preset` and sends
`{"serverName":"document-worker"}` to OPS 8090 only when the dedicated
capability returns the exact enabled schema. Checks start immediately and
repeat every 60 seconds. No claim or PDS write can occur in watch mode.

Execution first checks the same capability, then claims one exact selected
preset if ready. It sends one bounded POST, exact body
`{claim:{officialRequestId,taskId,projectId,npcId,payloadSha256,claimStamp},
artifact,predecessorReceiptRef}`. The claim stamp is the exact persisted
running-row value, artifact is a JSON object and predecessor receipt may
be null. Storage source revisions and authority are resolved by PDS, never
supplied by command arguments. Errors are not retried by the worker.

## Representative planning (explicit opt-in per invocation)

Use the same worker with the additional option below. Default invocations
still select only the preset operation.

```sh
node cli.mjs --execute --db "$HOME/Workspaces/Workers/data/workflow-planner/workflow.sqlite" \
  --official-request-id '<exact official ID>' --task-id '<representative planning task ID>' \
  --operation npc.plan-representative [--audit-dir '/absolute/private-new-directory']
```

The worker requires the exact PDS representative capability and a completed
same-run preset at claim time. The already-claimed row and its claim stamp
authorize the typed POST to the representative reader. Only the exact official
character and current, selected master concept and fresh preset context may
reach the renderer. PDS supplies an exact read basis; the original basis is
sent back with the content-only artifact. No previous-incarnation or backup
content, ownership claim, preset fallback, or worker-side source CAS is used.
The ordinary PDS write acknowledgement is required before this worker completes its
exact row. Unknown outcomes do not cause a second render or POST.

Optional audit is permitted only for this explicit execution; input, exact
prompt, and result go to separate private files, not worker stdout. To check
representative PDS capability without claiming or rendering, append
`--operation npc.plan-representative` to the watcher command. Its healthy
heartbeat reflects the selected PDS capability, not a live inference test.

### Representative folder-snapshot source mode

Use the same explicit representative CLI flags. Its readiness probe is now
`GET /v1/npcs/ownership/workflow-plan-representative?inputMode=folder-snapshot`.
The scoped task read sends `{claim,inputMode:"folder-snapshot"}` to the existing
`/read` handler and accepts only exact claim/CAS basis, character and current
preset metadata. The old master concept projection is never fetched or rendered.
The publication body is unchanged. PDS advertises
`workflow.representative-plan-write.v1` and returns exact `{"ok":true}` only on
successful storage. The workflow row alone decides duplicate execution and
completes without a receipt ID; failures or unknown outcomes still require
reconciliation. Preset publication retains its existing receipt contract.

The existing PDS MCP tools enumerate the complete recursive inventories of
`binari/concept` and `binari/npcs/<npcId>/planning` using empty local manifests.
Each file is fetched by exact path, size and SHA, in chunks, into the two private
temporary input directories. Both manifests are checked again before rendering;
any changed inventory aborts. Every file is read and validated again, linked
to its exact scope, relative path, size and original SHA. For representative
planning only, the worker parses the exact `sections/character` and
`sections/expression` metadata and every field referenced by their current
`fieldIds` indexes. It verifies path/ID correspondence and the shape of each
selected file, then supplies section titles, descriptions and summaries plus
indexed field labels, values and summaries. New indexed fields in either
section are included without adding a worker allowlist. A missing or malformed
indexed field fails closed. Other concept sections, unindexed files, and all
NPC planning contents are excluded from parsing for the prompt. Official
request intent and fresh preset metadata remain separate and unchanged.

The optional local input audit traces all verified files with path, size, digest
and disposition without storing skipped content. There is no model
summarization, implicit fallback or silent truncation. Prompts over 192 KiB fail
closed. Temporary downloads are removed on success or failure; opt-in audit
files remain private and separate from download scratch.

### Independent representative image worker

This worker is a separate process, not a central executor. Configure the
existing trusted image host with `WORKFLOW_IMAGE_HOST_CONFIG` (absolute path to
an owner-only JSON file) and `WORKFLOW_IMAGE_HOST_CONFIG_SHA256` (its exact SHA).
The host config must pin the installed Codex binary, legacy Workers and NGS
modules, and already-approved output directories. The renderer does not accept
commands or paths from the task. To check the configured pins without starting
a model, run from the release directory:

```
node --input-type=module -e 'import {probePortraitRenderer} from "./portrait-renderer.mjs"; if (!await probePortraitRenderer()) process.exitCode=1'
```

Modes (`--db` is the canonical absolute existing planner DB path):

```
node image-cli.mjs --run --db /absolute/workflow.sqlite
node image-cli.mjs --watch --db /absolute/workflow.sqlite
node image-cli.mjs --execute --db /absolute/workflow.sqlite --official-request-id ID --task-id ID
```

Only `--run` polls and automatically processes runnable work. It picks at most
one pending representative image at a time from planned runs after the exact
same-run representative document is completed. The read-only lookup shared in
`workflow-ready.mjs` cannot claim work; the normal exact SQLite CAS authorizes
the claim. `--watch` checks readiness without selecting work. `--execute` is an
explicit one-shot through the same authority path. The OPS heartbeat timer
reports the ready image service separately from the asynchronous renderer;
phase logs contain no source or image content.

The worker checks PDS's current claim-bound basis, downloads and verifies both
complete source folders in private scratch, and uses only the indexed master
character/expression sections and exact representative category whose content
agrees with PDS. The legacy native image runner must return one actual-tool,
verified PNG. The worker sends that original to the exact PDS portrait route
and completes only its own claim after the exact ordinary write ACK. Unknown
outcomes remain running for reconciliation, never a fresh claim or second
publish. Provider-managed original output follows the legacy provider's file
ownership; worker-owned temporary files are cleaned up. No permission changes,
live model startup or deployment are performed by installing the files alone.

The image resident also handles the exact `npc.portrait-idle-reference` after
the same-run `planning_idle` completes, then the eight exact directional
`npc.portrait-direction` tasks after that idle reference completes. The same
CLI needs no change for resident execution; one-shot testing may append
`--operation npc.portrait-idle-reference` or
`--operation npc.portrait-direction` after the exact IDs. Each stage requires its
own PDS readiness before claiming. Idle reference uses the current representative
PNG; directional portraits use the current idle reference PNG with legacy
camera-view vocabulary, never a flat image rotation. The worker checks the
reference bytes against their canonical asset name and SHA before attaching one
private local reference, which is cleaned with render scratch. Same exact PDS
`{categoryId}` and ordinary write ACK, no version or receipt contract. The image
worker does not claim or run the resulting animation or frame tasks.

In resident `--run` mode, SIGTERM/SIGINT stops accepting new tasks and drains
the current task without aborting its renderer, publication or health pulse.
One-shot cancellation is unchanged. This does not protect against external
SIGKILL or a service supervisor's forced-exit deadline; use confirmed idle or
signal and wait for normal exit before replacing the resident.

Once an image claim is acquired, a failure before the publication request is
sent records `failed` on that exact running claim. It does not unlock any
dependent task immediately. The resident can claim that exact failed task once
its 10-minute cooldown elapses, at most three retries (in addition to the
initial attempt). Claiming a retry increments its counter atomically; claiming
pending work does not. If publication was attempted but its
result or the completion update is unconfirmed, the task stays running for
reconciliation rather than risking another write.

Fresh four-document workflows consume only the exact current role-tagged
portrait-art category's `이미지 제작 지시` and selected pose category's
`포즈 제작 지시` Markdown blocks, with the official character identity. The
worker still verifies both complete folder snapshots, but does not send raw
Master Concept or unrelated planning text for fresh jobs. If a fresh
workflow's approved blocks are missing or malformed, the worker fails closed;
old staged Markdown without fresh markers retains its previous input shape.

Idle references additionally wait for the same official run's exact completed
representative image, even when the independent idle plan is already complete.
Representative output must pass the pinned native decoded PNG transparency
contract before canonical write. This checks PNG and alpha, not the subject
matter or whether it visually matches the character.

### Neutral 2D motion reference

The existing image worker handles the exact `motion-preset.convert-2d.image`
task (`motion_2d_image`) in the formal motion preset conversion workflow.
It checks the original request and selected task against the workflow DB,
then verifies the source preset through the claim-bound PDS route. The native
image adapter accepts only the fixed neutral-reference marker, with no NPC
identity, visual source attachment, or request-supplied path. It asks for one
flat monochrome, faceless full-body mannequin on a transparent background.

The PNG is published through PDS with its content hash. The worker marks only
its exact task complete after the matching receipt; errors after dispatching
publication remain reconcilable. No NPC portrait, project catalog item, or
other workspace is created by the image worker.

Cinematic source images are a separate official `cinematic.source.generate` job. The existing resident image worker validates the exact planner/PDS text, then reads the current canonical Binari Master Concept from loopback PDS. It selects only the active **시네마틱 영상 디자인** category and provides its digest-verified Markdown as the shared visual style, separate from the exact shot title and prompt. Every cinematic source path (no image, pinned references, or one published frame for an edit) receives the same complete, unfiltered style document. Shot text and attached images describe scene, identity, and staging, not an alternate visual style. Uncast character handling does not select or override the visual style. A variation retains its source staging and applies the current shared cinematic design even if the source was rendered in another style. If the document is missing, archived, or invalid, the job does not call the model. The worker logs the selected design digest on success, uses the pinned native scene provider once (`transparent_background=false`), and publishes the original 1536×1024 PNG to the source library. It does not enqueue animation or interleave with other image calls. Unsupported geometry/format is rejected rather than resized; ambiguous native generation is not automatically repeated.

### Abandoned NPC portrait work before publication

When the local Planner provides `portrait_read_owner_pid`, the NPC portrait
worker writes its process identity in the running-claim transaction, and removes
the marker with an exact compare-and-swap immediately before dispatching
the result to PDS, not before rendering. The
resident worker records `WORKFLOW_PORTRAIT_READ_OWNER_LOST` and an ordinary task
failure only for that pre-publication claim if the local process is proven absent
(`ESRCH`). It leaves active owners, unmarked legacy claims, unknown process
states, and attempts whose publication may have begun untouched. PID reuse is conservative: a live
PID suppresses this classification. Retry count, delay, artifacts and conflicts
retain their existing policy. No path here submits, resets or republishes work.
The marker is intended only for the same Mac and local Planner database.

Release the Planner schema compatibility change first (separate Services
release); the image worker remains compatible without the column, but cannot
prove an abandoned read then. An older strict-schema Planner cannot reopen a
database containing the marker; rolling back that far requires verifying no
marked work, stopping writers and having the operator remove the column via a
verified database maintenance procedure before restarting the old version.
Unknown rendering/publication outcomes still require reconciliation.

For cinematic stills, provider results remain private until the first PDS
publication RPC. Local generation or invalid geometry before that boundary
is an ordinary failure, with safe stage/reason and dimensions when available.
No-save proof is never assumed once publication starts. A transient folder
MCP FOLDER_BUSY is retried with short bounded backoff on that read only.

### Codex session lifetime
The resident worker owns a private stdio app-server connection. Reuse lasts at most
five minutes from process start for admitting new work. At expiry an active turn
can finish; an idle connection closes, and the next job starts a new process.
Each invocation uses one fresh ephemeral read-only thread and confirms its end
before unsubscribing; requests never resume or fork threads. An uncertain turn
is not replayed by the transport. The image worker still requires the pinned
tool invocation, arguments, output identity and PNG checks before storage.
Operational diagnostics record timings and fixed outcomes without prompts or
provider outputs. The transport modules are byte-identical in the image and
document scopes because OPS packages these targets independently.

The image host configuration still binds the installed Codex path and pins
local proof source files, but does not pin a particular executable digest.
An app update that replaces the executable rotates the connection before the
next image job. It does not interrupt an active job or bypass result proof.

### Independent image slots
Slot 1 (default) and slots 2–4 are separate resident processes. OPS provisions
their selectors, release paths, logs and heartbeat identities independently.
Each process uses a private temporary root and each task retains private
scratch files and a separate Codex thread. Only the workflow ledger and
PDS-backed assets are shared. No local scratch path is passed downstream.
The slot pause is checked on both sides of acquiring the per-slot active
lease, protecting the full claim, render, publish and completion interval.

For formal `spirit-v2` props, `prop_pixel_source` uses the existing image
renderer with the prior stage's exact full-size transparent cinematic detail
as reference. It redraws the prop in pixel-art style without changing its
placement, silhouette or parts. The 1536×1024 RGB chroma-green intermediate
is not a published asset. The postprocess worker removes green in
`prop_pixel_detail` and applies the final pixel correction at one-fifth scale;
the spirit lane continues to use the original cinematic detail.

## NPC SpriteSheet

The one official `npc.animation.spritesheet` request has portrait-and-brief and
V2V inputs. The portrait-and-brief branch retains its existing directional
portrait binding and selected presentations. V2V pins the exact chronological
frames (including the first and last) and the original representative portrait.
A direction has one packed guide, one ImageGen render, one 2× whole-sheet
upscale, and a publication step. Directions are independent. The guide and
normalized render use square cells throughout:

| Frames | Grid | 1× packed atlas | 1× cell | 2× packed atlas | 2× cell |
| --- | --- | --- | --- | --- | --- |
| 16 | 4×4 | 1024×1024 | 256×256 | 2048×2048 | 512×512 |
| 12 | 4×3 | 1180×885 | 295×295 | 2360×1770 | 590×590 |
| 9 | 3×3 | 1023×1023 | 341×341 | 2046×2046 | 682×682 |

The existing whole-direction fit scales both axes together once; there is no
additional silhouette-height target or independent fit of individual poses.
Native ImageGen output with the same aspect is uniformly scaled as a whole.
If the provider uses a different aspect, proportional grid cells are fitted
whole at one shared scale, with transparent padding and no content detection.
The dedicated Upscale Worker applies one 2× pass; model grid padding is removed
at the exact doubled boundary. Final cells are mechanically cropped row-major.
The 1× and 2× editions remain independently published; existing assets are not rewritten.
The owner-private `npc-spritesheet-ready.json` records Image Worker readiness.

### SpriteSheet single-frame redraw

`npc.animation.spritesheet.frame.redraw.render` is a standalone image task, not
a sheet re-generation or frame-layout edit. PDS binds the active claim to the
current frame and, except at index zero, its immediately preceding frame. The
worker proves both sources by hash, gives them distinct ordered references in the
same pinned Codex CLI ImageGen call, and writes only the selected frame through
the claim-bound PDS redraw route. The rendered PNG must retain true transparency
and the existing frame canvas. If native output differs in resolution, only
that replacement frame is uniformly fitted to the existing canvas, with nearest
neighbor for pixel art. The original atlas and other frame files are not inputs
to that normalization. Publication evidence is checked before any worker retry
can send another render.

### Generation deadline and uncertain background saves

A claimed image task gets a 20-minute generation deadline from its first
render call. Additional model calls in that task share the deadline.
Queue wait, input reads before rendering, and the final publication call do
not share its cancellation signal. A timeout follows the existing failed
attempt and retry policy rather than cancelling the parent request.

When a background layer's save cannot be confirmed, the image worker asks
the authenticated save recovery route to verify the exact claim. Only a
confirmed missing receipt can release it as failed for retry. A still-active
save, a published receipt, and an unavailable or inconclusive recovery do
not authorize another render or removal of any completed layer.


NPC design has two independent milestones: image generation and Filex publication.
If the publisher cannot confirm the write, a resident image worker rechecks the exact
claim without re-rendering. A verified receipt completes it; confirmed absence with a
Filex fence fails it under the ordinary retry policy. A busy or unreachable store is
left unchanged. Live owners are not interrupted. For rows without an owner, the sweep
allows the full render window and an additional publication grace period.
