# Workflow file worker: exact NPC deletion candidate

Node 24+ built-ins. Self-contained, with exact copies of Planner
`planner.mjs` and `envelope.mjs` from
`f24d23a3fef72ed74ca6e0d93cb34287229530b5` under `vendor/planner-f24d23a/`.
The worker imports only revalidation/JSON helpers; the vendored database store
is used by the test fixture only. Run isolated tests with
`node --test`. Nothing runs on import or install. The candidate exports
`runDeleteFromPath({dbPath,officialRequestId,taskId,pds})` for a trusted
explicit one-shot caller. An existing canonical dedicated workflow
database must have owner-only permissions; no schema or new fields are created.

The worker accepts one explicit official request and task ID, never the next available task. It
rebuilds the deterministic exact operation and NPC from the stored official
payload, compares the canonical payload and RS SHA, and verifies the selected
task, worker type, planned run and dependency inside one SQLite writer
transaction. The current Planner makes deletion the first task, so its exact
frozen predecessor is NULL; a database-only dependency edit does not authorize
execution, even if it points to a completed task.

A one-row CAS changes only the selected task from pending to running before
contacting storage. The injected `pds.deleteExactNpcFolder(command,claimStamp)` is called
at most once; no RS or legacy Filex lease is queried by this worker. The
command is exact typed metadata: official request ID, task ID, project, NPC,
payload hash, exact-folder scope, history preserved, no old data reused. It
never accepts a filesystem path. An adapter must establish trusted PDS
execution authority and supply exact generation/source CAS using the separately reviewed server contract. The local port sends the exact
claim stamp, letting PDS independently verify the running task. A workflow DB row is not a PDS credential or proof
of safe concurrency.

The adapter must verify a committed deletion and exact target absence, then
normalize to `workflow.pds-delete-receipt.v1` with the original
`officialRequestId,taskId,projectId,npcId,payloadSha256,operation`,
`status:"committed",verified:true,targetAbsent:true,receiptId`. This is an
internal interface, not a PDS wire contract. A valid receipt lets the worker
directly move only its own claimed task to completed and store the opaque
receipt ID in result_ref, through another exact one-row CAS. All other tasks
and the entire workflow_runs table remain byte-for-byte unchanged; downstream
readiness derives from the completed predecessor later, not another write.

A lost response, wrong receipt, or failed final CAS is reported as requiring
reconciliation. The worker never resets/reclaims that row, even after
restart or an early crash, and never calls delete again for a running or
completed task. A future reviewed read-only receipt reconciliation flow is
needed for such cases. The runner/localhost transport are included, but leave live launch and
deletion authorization entirely to an approved operator. The PDS capability
and independent authority must be in place before enabling this worker.

The vendored source is pinned by `vendor/planner-f24d23a/SHA256SUMS`. For
provenance, compare the exact blobs against the same paths in the upstream
Planner commit named above. Deployment need not mount or import another repo.


## Explicit operator commands

Watcher, no task selection or deletion:

```sh
node cli.mjs --watch --db "$HOME/Workspaces/Workers/data/workflow-planner/workflow.sqlite"
```

This process checks the database read-only and requires exact HTTP 200
`{enabled:true,schemaVersion:"workflow.pds-delete-receipt.v1"}` from
`GET http://127.0.0.1:8030/v1/npcs/ownership/workflow-delete` before sending
`POST {"serverName":"file-worker"}` to the fixed OPS heartbeat endpoint
`http://127.0.0.1:8090/api/service-heartbeat`. Capability failure suppresses
healthy reports; OPS delivery failure is logged separately. It checks
immediately and every 60 seconds, and has no listener, task list or POST to
PDS. There are no runtime URL or route overrides.

Only after action-time authorization for the single exact NPC folder:

```sh
node cli.mjs --execute --db "$HOME/Workspaces/Workers/data/workflow-planner/workflow.sqlite" \
  --official-request-id '<exact official ID>' --task-id '<exact deletion task ID>'
```

Requires the same ready capability before any claim. Only one bounded
POST can follow a successful exact local claim, with body `{claim:{...}}`.
The PDS authority must back up and independently verify the deletion and
absence before returning its normalized receipt; only then can this worker
write completion. A lost response is never retried by the worker.

## Directional native PNG postprocessing worker

Launch only after PDS reports the exact `workflow.frames-write.v1` capability:

```sh
FRAME_ALPHA="$HOME/Workspaces/Workers/runtime/frame-alpha"
node postprocess-cli.mjs --run \
  --db "$HOME/Workspaces/Workers/data/workflow-planner/workflow.sqlite" \
  --config "$FRAME_ALPHA/adapter-config.json" \
  --model-pins "$FRAME_ALPHA/verified-model-hashes.json" \
  --worker-source '<absolute reviewed Worker release with frame_full_alpha_cli.py and frame_processing.py>' \
  --sam-source "$FRAME_ALPHA/sam2-source"
```

This process polls the shared ready lookup and sequentially claims only
`npc.frames-postprocess` rows with their exact motion+direction animation
predecessor completed. It reads only the current canonical PDS native manifest
and verifies every PNG against the exact predecessor, byte count, order and
SHA-256 before calling the installed offline BiRefNet/SAM2 matte pipeline.
It does not download models, read Filex directly, or encode/extract video.

The existing BOX half-size + 32-color + binary-alpha implementation runs once
for each direction. Crop and palette are common across frames of that direction,
not across all eight directions. The original native sequence remains untouched.
Each attempt uses private temporary files and removes them in normal success/failure.
Only the new alpha and pixel PNGs and manifest pair are sent to PDS; its success
ACK permits CAS completion for this exact task. A read or render failure closes
the exact task as failed; an uncertain publication leaves it running and never
retries automatically. The OPS heartbeat is independent every 60 seconds while
PDS advertises availability. No operational app changes on install/import.

Isolated checks: `node --test`, and `postprocess-render.test.py` with a reviewed
Worker source on PYTHONPATH and Pillow installed. The latter generates its own
synthetic PNGs and stubs only learned alpha inference.

### Non-NPC 2D motion preset

Postprocess now owns `motion-preset.convert-2d.encode` and
`motion-preset.convert-2d.finalize` in the existing resident service. Each
direction can encode as soon as its exact animation PNG task is complete.
The worker reads a claim-bound binary PDS bundle, checks the frame manifest
against the task receipt and verifies each PNG's order, size, dimensions and
SHA-256. Fixed local FFmpeg/ffprobe creates and checks one H.264 MP4 (no audio,
up to 8 MiB) in temporary storage; this path never calls the NPC
alpha/pixel renderer or loads a GPU model.

After all eight exact directional encode receipts are complete, Postprocess
requests final publication through PDS. It does not write canonical files
directly and does not rerun a task when publication may already have committed.

### Selected NPC motion presets

The `ngs.npc-one-stop.selection.v1` and `ngs.npc-one-stop.selection.replace.v1`
schemas keep the existing portrait and native PNG/pixel workers. They
publish only the immutable preset selections in the official request.
Each selection binds the exact preset ID, pose, and full eight-direction
asset-set SHA-256; a changed or missing source is not replaced by walk/run.
The unrelated generic 2D preset conversion lane is unchanged.

`vendor/npc-motion-selection-v1/envelope.mjs` is an exact copy from the
services Planner at `e080f3481bdf1525981a35e46d864d194059ae31`. Its narrow
media-branch projection and fixtures assert the exact tasks and dependency
identities. The package is carried independently in the existing worker
release roots. No new worker role, model, or runtime dependency is needed.

Animation-only regeneration reuses the selected-frame lane with the exact
same-run animation task as its only dependency. PDS serves that request's
privately staged raw sequence, never the older visible slot. The normal
scoped result ref is written only after PDS confirms the coherent
raw/alpha/pixel replacement.


### Official sound-effect edge trim

`audio_effect_trim` has no model or external executable. It runs only after an
exact same-request private audio stage completes. Frame-aligned mono/stereo PCM16
trimming keeps all internal pauses and retained samples unchanged, with a 10 ms
minimum quiet edge and a 3 ms guard. PDS owns final publishing and completion.
An entirely silent input is rejected without a Filex asset.

## Six-way portrait SpriteSheet references

Only the current six-way portrait expansion adds `sprite-quarter` and
`sprite-pixel` for each of its six non-center directions. Both deterministic
outputs depend directly on that direction's original transparent PNG;
neither reads or changes the existing ordinary quarter, pixel-source, or
pixel lanes. Filex derives the RGBA canvas from the pinned directional
original: round each dimension to one quarter, keeping the original
composition and transparent margins. Sprite-pixel uses the same
deterministic palette correction as the ordinary portrait pixel
postprocess. The worker still understands the legacy 448×352 canvas during
rolling deployment; new Filex publications use source-relative dimensions.

### V2V SpriteSheet frame alignment

For one V2V SpriteSheet request the planner still schedules eight independent
`image render → postprocess split` lanes (16 tasks). The render checkpoint
atomically pins the generated 1024×1024 transparent 4×4 sheet and the exact
4×4 motion reference submitted to ImageGen. The postprocess lane checks both
hashes, aligns each row-major cell's visible alpha bounds to the same reference
cell using a uniform scale and center translation, then performs the existing
4× upscale and publish. Missing references or empty cells fail explicitly rather
than producing unaligned output. The checkpoint is removed once that direction
is durably published. Portrait+prompt jobs and already published clips are
unchanged. Deploy the four image slots and the postprocess worker together;
finish in-flight V2V handoffs before switching the checkpoint contract.

### SpriteSheet frame Apply

One `file.update` request for a `spritesheet` frames folder is planned as
three independently claimed postprocess tasks:
`sprite_frames_position` → `sprite_frames_reorder` →
`sprite_frames_delete_renumber`. The position task reads and translates
only kept frames with nonzero offsets, checking the original index, digest
and frame geometry. Reorder and delete/renumber send the active claim only.
PDS holds the intermediate stages privately; only the terminal task returns
the published frames-folder path. Legacy edits that target a single PNG
retain their own one-task contract.

### NPC design still-image transparency

`npc_design_remove_background` claims the existing raw predecessor and publishes
through the existing NPC design alpha operation. PNGs with both genuine
transparent and visible samples are published byte-for-byte. Completely
transparent PNGs fail before conversion. Originals and variations require genuine
transparency at generation and never invoke the removal model; their
follow-up step authenticates the predecessor. Variations are committed
byte-for-byte. The original is also committed byte-for-byte in the original
slot. Only its protected reference variant is reframed: retain the whole
nonzero-alpha subject at native scale, with each edge having 5% of the
corresponding final canvas dimension (rounded up to whole pixels). Only the separate portrait path sends RGB or opaque RGBA to removal
only when their background is chroma green; other opaque backgrounds fail
explicitly and must not be published as cutouts. Removal uses only the installed
offline CorridorKey v2 MLX FP32 static profile (single-frame, green screen).
Portraits are rotated to fit the landscape model profile and rotated back.
Output keeps the source dimensions, with no resize for images fitting the
profile. Empty or fully opaque cutouts fail; a subject may touch the edge.
The worker never falls back to another model or downloads weights. Published
assets, request types, and output locations remain unchanged.
