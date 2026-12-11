# Formal one-result BGM worker

The BGM model configured for this worker is ACE-Step 1.5 XL-SFT + LM 4B HQ. No Turbo, effect, or TTS fallback for BGM. This lane accepts
one official `audio.generate` / `audio_generate` / `audio` task, acknowledged by
Request Service and bound to the exact Planner payload, whose only accepted
kind is `bgm`. Fixed duration is 10–30 seconds; `durationSeconds: null`
activates the HQ model’s own duration plan, with optional `text` for exact lyrics.
Optional `targetDurationSeconds: 60` enables full-length mode for automatic
duration. The HQ provider restricts the model's duration vocabulary before
composition to 60 seconds through the existing maximum (120 seconds or the
runtime's lower hardware bound). The LM still selects the length. Up to five
plans are permitted, but only a qualifying plan is rendered; a short plan or
WAV is never published as a full-length result. Plain automatic and fixed
requests keep their existing duration behavior. The model’s output must fit
the bounded 10–120s WAV contract. Exact Planner audio envelope from `e5db988`.

The CLI accepts explicit owner-managed paths and config:
`audio-cli.mjs --run --db <private workflow sqlite> --adapter-module <trusted absolute module> --adapter-config <trusted absolute binding>`.
Trusted adapter module is `adapters/load.mjs`, with a 0600 config of exact shape `{"schemaVersion":"workflow.bgm-adapter-binding.v1","hqBinding":"<absolute verified HQ file>"}`. HQ auto provider: `workers-hq-auto-2a29687f0724`. Verify the separate installed binding with model capability preflight before configuring a resident process. Fixed requests keep the existing instrumental default; only auto requests may supply a BGM vocal cue.

## Workflow capability: BGM caption preparation
The existing audio worker still owns one `audio_generate` task and one final
WAV. It receives the approved brief and the active sound Master Concept from
PDS. Before starting ACE-Step, it invokes the installed Codex CLI in read-only,
ephemeral mode, using only the concept title/body and the request title/brief,
duration choice, and existing vocal mode. Prompt authoring rules are maintained
in `bgm-caption.mjs`: one English narrative paragraph, melody and instrumental
roles, arrangement and dynamics, musical arc and resolution or loop, and
limited compatible additions where the brief leaves room. The output schema
accepts only a caption, at most 2,000 characters. Source Markdown is never
sent directly to ACE-Step, including on timeout or invalid output.

The caption is shared by the composer and renderer. Approved lyrics/humming
and duration are forwarded unchanged, and this capability does not infer or
change structured model settings. A CLI failure is reported as
`AUDIO_CAPTION_FAILED` (phase `caption`) and uses the common task retry path.
No new task type, queue, RS/Planner schema, or PDS storage contract is needed.

## PDS / Filex contract

- GET loopback PDS port 8030 `/v1/audio/ownership/workflow-generate` receives
  `{enabled:true,schemaVersion:"workflow.audio-generate-write.v1"}`.
- POST `/read` under that path receives exact `{claim}`, with claim
  `{officialRequestId,taskId,projectId,payloadSha256,claimStamp}`. PDS independently
  checks the running row and the authoritative active category in Master Concept
  `group.sound`, returns `{conceptId,sectionSha256,title,content}` (content max
  256 KiB). No archived or alternative category may substitute.
- The adapter returns exact `{wav,bpm,bpmBasis}`. A model BPM is integral 30–300
  verified as a same-job generation condition before forwarding; it is **not**
  independently measured from the WAV. Without trustworthy BPM use
  `{bpm:null,bpmBasis:"unavailable"}`. No guessing from prompt, title, or filenames.
- POST base `{claim,source:{conceptId,sectionSha256},artifact:{mimeType:"audio/wav",sha256,bytes,base64,bpm}}`.
  PDS/Filex independently verify exact claim, source and single PCM16 RIFF format/data.
  Filex stores `audio.wav` and `metadata.json` under
  `canonical-files/binari/audio/<officialRequestId>/`, deriving true duration from
  WAV samples and `bpmBasis` from the verified reporter value. Worker neither
  touches Filex directly nor writes to NGS. Only exact
  `{ok:true,resultRef:"canonical-files/binari/audio/<officialRequestId>/metadata.json"}`
  completes the claimed task.
- Only explicit HTTP 422 `{error:"WORKFLOW_AUDIO_REJECTED_BEFORE_WRITE"}` is a
  definite post-send failure. An unknown outcome keeps the task running for
  reconciliation and doesn't generate a replacement. Definite failures follow
  shared retry rules: 10 minutes, cap 3, increment only on successful exact claim.
  Do not reuse the old media reservation/receipt workflow.

## Model-free verification

`node --test` uses temporary independent Planner DBs and fixture WAVs. It never
loads production data or starts a model. This is not confirmation of readiness,
deployment, actual generation, or sonic quality.

### Concept and vocal input

`worker-audio` still claims the same single `audio_generate` task. Catalog
requests retain the claim-bound PDS concept read. A direct request
(`conceptId: "direct"`, `conceptText`) reads the PDS claim-bound synthetic
concept; before proceeding, the worker validates the exact registered text,
fixed title and UTF-8 SHA-256. WAV publication retains the same source binding.

Empty vocal input keeps instrumental behavior. A nonempty `text` is the
supplied vocal text and is forwarded without alteration. Alternatively, an
exclusive `lyricsRequest` runs a separate tool-free Codex CLI turn with a
structured Korean-lyrics output contract; those lyrics, not the music caption,
go to ACE-Step. Both vocal modes require automatic duration. Failure to obtain
valid generated lyrics fails the existing task before any rendering or
publication; the worker does not substitute the caption, silently strip lyrics,
or log them.


## Exact existing-song instrumental request

`audio.separate` / `ngs.audio-separate.v1` binds an existing official song ID
and the claimed published WAV SHA-256; it accepts no prompt or exposed tuning.
The resident worker authenticates the separate PDS read and WAV asset using the
exact running claim, validates the bytes/duration and generates once per
worker attempt. Only one new PCM16 WAV is published to the new official request.
The original never appears in a write body. A changed original, equal output
digest, invalid WAV or result differing from the actual input duration by more
than 100 ms is refused without padding, time stretching or text-only fallback.
PDS resolves the new title and lineage; BPM is unmeasured.

A separate 3-thread CPU process uses the approved becruily **Mel-Band
RoFormer Instrumental** model, not the BS model, MDX, Demucs, or ACE-Step.
It generates the instrumental directly using the audition's 11-second windows
and 50% complementary sine-squared overlap; no additional denoiser, original
mix, or global effect is applied. 44.1 kHz model output returns to 48 kHz stereo
PCM16 at the original frame-equivalent length with a gain guard only for a
clipping peak. Vocal removal remains model-dependent and should be auditioned.

Provision an owner-private (0700) dedicated runtime
`~/Workspaces/Workers/runtime/mel-band-roformer-becruily` with its own
`venv/bin/python` and four owner-private regular files: `model.ckpt`,
`model.json`, and `arch/models/bs_roformer/{mel_band_roformer.py,attend.py}`.
The model kernels are from ZFTurbo Music-Source-Separation-Training commit
`1523206d12a521bdb20673726562524cf0f9635b` (the upstream folder name is
`bs_roformer`, but only the Mel architecture is loaded). The worker verifies
the checkpoint, normalized audition configuration and source SHA-256s plus
dependency versions before strict weights-only load. Provision reviewed
artifacts separately; no downloads or fallback occur during a job. This
runtime is never required for normal BGM generation.

## Effect generation (Stable Audio 3 Small SFX)

`audio.effect.generate` is a separate formal contract (`ngs.audio-effect-generate.v1`),
with one `audio_effect_generate` claim on the existing audio worker. New two-stage plans hand the untouched PCM WAV to PDS private staging; the audio worker does not trim or publish it. The existing postprocess worker then owns `audio_effect_trim`. The exact
approved prompt and 0.25–8 second duration go to the SFX-specific model, not
ACE-Step, Master Concepts, Codex, or a hosted model. The adapter executes the
pre-provisioned Apple Silicon MLX runtime only when its reviewed Small SFX
checkpoint set is present. A missing installation disables only effect
polling; no model download or fallback occurs in a job.

The reviewed Stable Audio 3 optimized MLX files and Small SFX reference use
the Stability AI Community License ([model card](https://huggingface.co/stabilityai/stable-audio-3-small-sfx),
[optimized weights](https://huggingface.co/stabilityai/stable-audio-3-optimized),
[license](https://stability.ai/license)). Model/runtime files are owner-local;
the worker source bundle contains only its bounded adapter. To provision the
tested Mac binding, keep the approved private runtime in
`~/Workspaces/Workers/runtime/stable-audio-3-sfx-20261111` and its three pinned
MLX assets in the already-installed HF snapshot. The worker verifies exact
checkpoint paths, byte lengths and the audited MLX entrypoint hash; do not
redirect model paths or accept installation requests through the formal API.

PDS effect readiness is read separately at
`/v1/audio/ownership/workflow-effect` (`workflow.audio-effect-write.v1`).
The worker sends only `{claim,artifact}`, one 44.1 kHz stereo PCM16 WAV, no
BPM, source concept or music metadata. PDS and Filex own publication and
terminal completion at `canonical-files/binari/audio/effect/<officialRequestId>/`.
The renderer applies bounded waveform gain and short edge fades, rejects
silent/non-finite/grossly overloaded output, and never sends a temporary file
name to PDS. All other audio ports remain independent.

### TTS model lanes
The formal `tts_voice_generate` task requires one model (`qwen3-tts` or
`voxcpm2`). It sends the exact caller-supplied Korean transcript and merged
voice direction to the selected offline adapter, without a composer or
fallback. PDS binds the choice and publishes it with the reference WAV. The
worker does not start previous queued jobs that lack the required choice;
Planner owns terminal acknowledgement. Already published voices stay usable.

The VoxCPM2 runtime uses MLX Audio 0.6.8 and `mlx-community/VoxCPM2-bf16`
at revision `a7fb80d9056983135a54ca3f71fcc5a637ccddf5`. Verify the weights
before provisioning `~/Workspaces/Workers/runtime/voxcpm2-voice-design`
(private 0700 directory, actual files under `model/`, isolated `.venv`,
`verified.offline` containing the revision and newline):
- model-00001.safetensors: `676b05649d915e63f2291a0b091bd72250785b2448fe14ec81f3566cf5f47950`
- model-00002.safetensors: `adddb9b85026763751beb20ba050aa46ef19b6b55cf6cb6a8c44ac8b06ec5cff`

`tts_dialogue_generate` separately uses pinned
Drama 3 and the published voice WAV/transcript. These lanes become available
independently from their respective owner-provisioned offline runtimes.
