"""One Stable Audio 3 Small SFX inference on an already provisioned Mac."""
from contextlib import redirect_stdout
from pathlib import Path
import hashlib
import io
import json
import math
import sys
import tempfile
import wave

# This is the reviewed local upstream MLX entry point, not downloaded at runtime.
RUNNER_SHA = "312c2833fac5ca270cbeebe7037b3fbeacd87b10c9b5d057587c5eaf824fb951"
RATE = 44100

def load_input(stream):
    packet = stream.read(16385)
    if len(packet)>16384:
        raise ValueError
    body = json.loads(packet)
    seconds, prompt = body['durationSeconds'], body['prompt']
    if set(body)!={'durationSeconds','prompt'} or type(seconds) not in (int,float) or not .25<=seconds<=8 or         not isinstance(prompt,str) or not prompt.strip() or len(prompt)>2000 or '\0' in prompt:
        raise ValueError
    return seconds, prompt.strip()

def render(seconds,prompt,root):
    import numpy as np
    runner=root/'scripts/sa3_mlx.py'
    if hashlib.sha256(runner.read_bytes()).hexdigest()!=RUNNER_SHA:
        raise ValueError
    sys.path[:0]=[str(runner.parent),str(root)]
    def pcm(path,audio,sample_rate=RATE):
        expected=round(seconds*RATE)
        if sample_rate!=RATE or audio.ndim!=2 or audio.shape[0]!=2 or audio.shape[1]<expected:
            raise ValueError
        audio=audio[:,:expected].astype(np.float64)
        if not np.isfinite(audio).all():
            raise ValueError
        # Treat gross decoder overflow and silence as failures, never publish
        # upstream full-scale clipping or pad out an invalid render.
        peak=float(np.max(np.abs(audio)))
        if not .002<=peak<=4:
            raise ValueError
        audio*=min(.80/peak,2)
        head=round(.0015*RATE)
        tail=round(.020*RATE)
        audio[:,:head]*=np.linspace(0,1,head)
        audio[:,-tail:]*=np.linspace(1,0,tail)
        with wave.open(path,"wb") as out:
            out.setnchannels(2);out.setsampwidth(2);out.setframerate(RATE)
            out.writeframes(np.round(audio.T*32767).astype('<i2').tobytes())
    with tempfile.TemporaryDirectory(prefix='ngs-effect-') as scratch, redirect_stdout(io.StringIO()):
        import sa3_mlx as model
        # Under 2s the distilled model may decode edge-heavy or invalid segments.
        # Give it a natural fade context, then return only the requested duration.
        path=Path(scratch)/'effect.wav'
        model.save_wav=pcm
        sys.argv=[str(runner),'--dit','sm-sfx','--decoder','same-s','--seconds',str(max(2,seconds)),
                  '--seed','1201','--steps','8','--out',str(path),'--prompt','TrackType: SFX. '+prompt]
        model.main()
        return path.read_bytes()

if __name__=='__main__':
    try:
        seconds,prompt=load_input(sys.stdin.buffer)
        sys.stdout.buffer.write(render(seconds,prompt,Path(sys.argv[1])))
    except (Exception,SystemExit):
        print('AUDIO_EFFECT_INFERENCE_FAILED',file=sys.stderr)
        sys.exit(1)
