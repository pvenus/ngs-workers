"""Qwen VoiceDesign or VoxCPM2 for a reference; Drama 3 for dialogue using that reference."""
import contextlib
import base64
import tempfile
import io
import json
from pathlib import Path
import re
import sys
import wave

def main():
    root=Path(sys.argv[1])
    value=json.loads(sys.stdin.buffer.read(5690001))
    dialogue=type(value) is dict and set(value)=={'taggedText','language','referenceText','referenceBase64'}
    design=type(value) is dict and set(value)=={'text','instruct','language','model'}
    if not (dialogue or design) or value['language']!='ko':
        raise ValueError('AUDIO_TTS_INPUT_INVALID')
    cue=re.compile(r'(?<!\S)\[([A-Za-z]+(?:[ -][A-Za-z]+){0,3})\] ')
    if dialogue:
        tagged=value['taggedText']
        if type(tagged) is not str or not 0<len(tagged.encode('utf-8'))<=16384 or not cue.search(tagged):
            raise ValueError('AUDIO_TTS_INPUT_INVALID')
        spoken=cue.sub('',tagged)
        if not spoken or re.search(r'[\[\]\x00-\x1f\x7f]',spoken) or any(len(t)>32 for t in cue.findall(tagged)):
            raise ValueError('AUDIO_TTS_INPUT_INVALID')
    else:
        spoken=value['text']; instruct=value['instruct']
        if (value['model'] not in ('qwen3-tts','voxcpm2') or type(spoken) is not str or not 0<len(spoken.encode('utf-8'))<=1100
                or spoken.strip()!=spoken or re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]",spoken) or not re.search('[가-힣]',spoken)
                or type(instruct) is not str or not 0<len(instruct.encode('utf-8'))<=3500):
            raise ValueError('AUDIO_TTS_INPUT_INVALID')
    model_dir=root/'model'
    if model_dir.is_symlink() or not (model_dir/'config.json').is_file():
        raise ValueError('AUDIO_TTS_MODEL_MISSING')
    with contextlib.redirect_stdout(sys.stderr),contextlib.ExitStack() as stack:
        reference={}
        if dialogue:
            transcript=value['referenceText']
            raw=base64.b64decode(value['referenceBase64'],validate=True)
            if type(transcript) is not str or not 0<len(transcript.encode('utf-8'))<=3200 or not 46<=len(raw)<=4*1024*1024:
                raise ValueError('AUDIO_TTS_INPUT_INVALID')
            folder=Path(stack.enter_context(tempfile.TemporaryDirectory(prefix='ngs-tts-reference-')))
            path=folder/'reference.wav'
            path.write_bytes(raw)
            reference={'ref_audio':str(path),'ref_text':transcript}

        import numpy as np
        from mlx_audio.tts.utils import load_model
        model=load_model(str(model_dir))
        rate=model.sample_rate
        if not 8000<=rate<=96000:raise ValueError('AUDIO_TTS_RATE_INVALID')
        output=[]
        total=0
        if design and value['model']=='qwen3-tts':
            if getattr(model.config,'tts_model_type',None)!='voice_design':
                raise ValueError('AUDIO_TTS_MODEL_MISMATCH')
            parts=model.generate_voice_design(text=spoken,instruct=instruct,language='korean',max_tokens=500,stream=False)
        elif design:
            if type(model).__module__!='mlx_audio.tts.models.voxcpm2.voxcpm2' or rate!=48000:
                raise ValueError('AUDIO_TTS_MODEL_MISMATCH')
            parts=model.generate(text=spoken,instruct=instruct,inference_timesteps=10,cfg_value=2.0,max_tokens=2000,stream=False)
        else:
            parts=model.generate(text=tagged,max_tokens=660 if len(cue.findall(tagged))>4 else 420,stream=False,**reference)
        for part in parts:
            a=np.asarray(part.audio,dtype=np.float32).squeeze()
            if not a.size:continue
            total+=a.size
            if a.ndim!=1 or not np.isfinite(a).all() or total>min(60*rate,(4*1024*1024-44)//2):
                raise ValueError('AUDIO_TTS_PCM_INVALID')
            output.append(a)
        if total<rate*.25:raise ValueError('AUDIO_TTS_PCM_INVALID')
        a=np.concatenate(output)
        if np.max(np.abs(a))<.001:raise ValueError('AUDIO_TTS_PCM_SILENT')
        buf=io.BytesIO()
        with wave.open(buf,'wb') as f:
            f.setparams((1,2,rate,0,'NONE','not compressed'))
            f.writeframes(np.rint(np.clip(a,-1,1)*32767).astype('<i2').tobytes())
    sys.stdout.buffer.write(buf.getvalue())

if __name__=='__main__':main()
