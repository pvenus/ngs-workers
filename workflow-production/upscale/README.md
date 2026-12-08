# Singleton upscale worker

This executable owns SeedVR2. It claims only explicit upscale requests, queued background upscale stages, the middle stages of NPC animation, and the V2V SpriteSheet finalizer. Wan generation never imports it. The existing postprocess worker consumes the verified upscale checkpoint, applies sizing and optional pixel correction, and hands the final PNGs to PDS. Intermediate checkpoint paths are private; NGS never resolves them.

V2V sprites claim only after PDS advertises claim-bound scale storage. Each direction reuses its verified ImageGen checkpoint, aligns and separates sixteen base images, runs three SeedVR2 passes (1× → 2× → 4× → 8×), and publishes 64 frames plus four 4×4 previews. Durable per-pass checkpoints are hashed against the ordered input frames and exact ImageGen predecessor so a failed private upload does not rerender. Output is visible only after Filex accepts every asset and the direction manifest. No V2V bicubic 4× fallback is executed.

Run exactly one OPS-managed process. The local singleton lease prevents duplicate instances; a separate resource lease serializes GPU execution with Wan. Unknown process cleanup keeps the lease and clears readiness instead of starting more work. Health is reported only after the pinned model and provider pass readiness. Do not start this alongside an older animation worker that can still claim upscale.

Cut over only after old combined requests have drained or been cancelled. The current staged graph performs 16 renders, 16 upscales, and 16 finishing operations per single named, dual-appearance NPC request. Old combined named jobs must not be silently resumed or reshaped. The still-image renderer preserves its role: generation only, with pixel finishing in postprocess.
