# Singleton upscale worker

This executable owns SeedVR2. It claims only explicit upscale requests, queued background upscale stages, the middle stages of NPC animation, and the V2V SpriteSheet finalizer. Wan generation never imports it. The existing postprocess worker consumes the verified upscale checkpoint, applies sizing and optional pixel correction, and hands the final PNGs to PDS. Intermediate checkpoint paths are private; NGS never resolves them.

SpriteSheet 2× upscale claims only an explicit request after PDS advertises its capability. It verifies each of the selected result's sixteen ordered 512px PNGs, including completed redraws, against the submitted SHA-256 pins, runs one SeedVR2 pass to 1024px cells, and publishes under the new request ID. The original sheet remains unchanged. V2V base generation is owned by the ImageGen and postprocess lanes, and never queues this worker automatically.

Run exactly one OPS-managed process. The local singleton lease prevents duplicate instances; a separate resource lease serializes GPU execution with Wan. Unknown process cleanup keeps the lease and clears readiness instead of starting more work. Health is reported only after the pinned model and provider pass readiness. Do not start this alongside an older animation worker that can still claim upscale.

Cut over only after old combined requests have drained or been cancelled. The current staged graph performs 16 renders, 16 upscales, and 16 finishing operations per single named, dual-appearance NPC request. Old combined named jobs must not be silently resumed or reshaped. The still-image renderer preserves its role: generation only, with pixel finishing in postprocess.

Detailed background props use a dependent whole-atlas 2× task. The image
worker saves the QHD rendered atlas as a private checkpoint; this worker takes
the completed, hash-pinned checkpoint and makes one SeedVR2 still-image call
for the entire atlas (2560×1440 → 5120×2880). It reapplies the exact 2× source
alpha, then returns the atlas to PDS. PDS alone splits the final image; no
per-prop upscale tasks, worker-side cropping, or logical placement changes.
