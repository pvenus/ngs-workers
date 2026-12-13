# Production document worker

The resident claims exact Master Concept, Story, Character Design, Actor, title,
map, assembly and prop-design document tasks. Use `--run --db /absolute/path`
for resident operation or `--watch --db /absolute/path` for readiness.
`--execute` requires a registered operation, exact official request and task IDs.

NPC image design no longer creates preset, trait or planning documents. Historic
NPC results are retained. Character Design and Master Concept remain independent
document workflows.

## 공식 프랍 디자인 문서 단계

기존 Document worker의 `--run` → `prop.generate.design` (`prop_design`, 무선행) 단계입니다. PDS의 정확한 `workflow.prop-design-write.v1` 기능 응답을 확인하지 못하면 공식 요청을 잡지 않습니다. 선택한 요청과 같은 `project / propId / context SHA`만 허용하고 PDS에서 받은 Master Visual 필드 두 개와 Prop Design Markdown을 독립 해시 검증합니다. 이전 풀 재생성 요청은 더 이상 작업을 인수하지 않습니다.

고정 Codex CLI 권한 읽기 전용, 도구/웹/플러그인 비활성, 임시 경로·입출력·시간 상한을 재사용합니다. 요청/자료는 형식화된 입력값 하나이며 임의 경로·실행 코드가 아닙니다. 결과는 하나의 `ngs.prop-design-spec.v1` 메타데이터입니다. 제목, 한 프랍 기본 이미지용 설명, 명시적으로 요청한 경우의 한 동작, 픽셀·비픽셀 이미지 자체의 독립 클릭 범위를 포함합니다. 범위는 정수 천분율로 기록하며 배치나 퍼즐 전이를 쓰지 않습니다. 설정되지 않은 동작이나 클릭 범위는 생성 후 암묵 적용하지 않습니다.

`POST /v1/props/ownership/workflow-design`는 작업의 정확한 claim과 하나의 typed artifact를 전달합니다. PDS가 `{ok:true,resultRef:"prop.design-spec.<canonical JSON sha256>"}`를 확인한 뒤에만 작업의 결과를 기록합니다. ACK가 불명확하면 성공/실패나 처리 재실행으로 돌리지 않습니다. 이 단계는 독립 산출물 저장일 뿐 최종 프랍 Filex 확정이나 미디어 생성은 아닙니다.

### Codex session lifetime
The resident worker owns a private stdio app-server connection. Reuse lasts at most
five minutes from process start for admitting new work. At expiry an active turn
can finish; an idle connection closes, and the next job starts a new process.
Each invocation uses one fresh ephemeral read-only thread and confirms its end
before unsubscribing; requests never resume or fork threads. An uncertain turn
is not replayed by the transport. The image worker still requires the pinned
tool invocation, arguments, output identity and PNG checks before storage.
Operational diagnostics record timings and fixed outcomes without prompts or
provider outputs. OPS packages the transport with each worker target independently.

The document worker runs the executable bundled in ChatGPT Desktop. After an
app update replaces that binary, the next document job opens a fresh app-server
connection. No worker restart or release is needed for subsequent app updates.


### Document worker slots

Launch the same document worker build with `WORKFLOW_DOCUMENT_WORKER_SLOT=1`
(default, OPS heartbeat `document-worker`) or `=2` (heartbeat
`document-worker-2`). Both use the same official workflow ledger. Its existing
dependency/claim/retry rules govern both slots; there is no new task or folder
lock. A worker that loses an exact claim does not mark it failed or charge a
retry. It immediately refreshes the eligible queue up to 16 times per tick.

Each process has a private, unique `TMPDIR` below
`~/Workspaces/Workers/runtime/document-worker-slots/<slot>/scratch/`.
Planning snapshots and render work stay inside that root. Codex receives that
slot's temporary directory; each ephemeral Codex thread starts in a fresh
per-task subdirectory. Final outputs still use the existing PDS contract.

An OPS deployment only pauses the target slot: create its `pause` sentinel,
wait for its `active` lease to disappear, then replace/restart that instance.
The lease spans selection, claim, rendering and publication. SIGTERM/SIGINT
stop new admissions in resident mode but let an already claimed job finish.
Only after verifying the old process has exited should OPS clear a leftover
lease after an abrupt crash, and only then remove the pause to admit work.

### Formal assembly metadata

`assembly.generate` obtains the approved map and pinned prop bindings from PDS
after claiming `assembly_metadata`. The existing typed Codex CLI executor
authors station placement and attachment offsets only. The worker checks the
output against the shared contract before publishing through PDS. Invalid or
missing model output fails the task; draft coordinates are never a fallback.
Generation v2 takes one overall intent and 1–8 ordered puzzles, each with its
own ID and intent. One CLI call authors the batch. The worker matches every
returned placement to an exact input ID and publishes the whole assembly only.
If PDS returns an already committed revision for the same request, the worker
reuses the exact result rather than rerunning Codex.

`assembly.update` uses the exact user-submitted puzzle edits and does not call
Codex. Manual edits can carry per-role scales (10–300%); omitted scales use 100%.
Both paths complete only after PDS returns the exact revision receipt.

Generation v3 also accepts spirit manifestation entries with an explicitly
selected published prop. The same typed CLI call chooses the position and scale
for each spirit and the usual placement/offsets for each well. The worker
verifies original IDs, types, bindings, and reachable spirit regions before
publishing; it never generates runtime rules or executable code.

Generation v4 additionally authors one declarative ritual-water definition.
Set `WORKFLOW_ASSEMBLY_VALIDATOR_DLL` to the trusted absolute validator DLL
path and `WORKFLOW_ASSEMBLY_VALIDATOR_SHA256` to the deployed artifact pin
for both document workers. The worker executes a fixed host dotnet command
without a shell and sends only bounded JSON stdin. Missing configuration,
wrong pin, invalid model data, or inconclusive validation fails the task
without publishing v4 metadata; older requests do not invoke the validator.

`title.generate` is the exact, model-free Unity title metadata adapter. It claims one `title_metadata` task, validates its admitted portable content against the title contract, and passes it to the fixed PDS title route. PDS validates the asset pins, writes one atomic Filex metadata revision, and owns completion. The worker verifies PDS completion without replaying a write.
