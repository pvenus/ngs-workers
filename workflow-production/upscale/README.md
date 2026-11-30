# Singleton upscale worker

This executable owns SeedVR2. It claims only explicit upscale requests, queued background upscale stages, and the middle stages of NPC animation. Wan generation never imports it. The existing postprocess worker consumes the verified upscale checkpoint, applies sizing and optional pixel correction, and hands the final PNGs to PDS. Intermediate checkpoint paths are private; NGS never resolves them.

Run exactly one OPS-managed process. The local singleton lease prevents duplicate instances; a separate resource lease serializes GPU execution with Wan. Unknown process cleanup keeps the lease and clears readiness instead of starting more work. Health is reported only after the pinned model and provider pass readiness. Do not start this alongside an older animation worker that can still claim upscale.

Cut over only after old combined requests have drained or been cancelled. The current staged graph performs 16 renders, 16 upscales, and 16 finishing operations per single named, dual-appearance NPC request. Old combined named jobs must not be silently resumed or reshaped. The still-image renderer preserves its role: generation only, with pixel finishing in postprocess.
