"""Compute alpha ownership using the CLI plan; preserve every visible source pixel."""
import argparse
import hashlib
from io import BytesIO
import json
from pathlib import Path
import sys

import numpy as np
from PIL import Image, ImageDraw

from adaptive_background_compose import build
from adaptive_background_plan import SCHEMA, validate
from adaptive_background_verify import verify_bundle


def separate(raw, source_ref, semantic_plan, segment):
    digest=hashlib.sha256(raw).hexdigest()
    if source_ref['sha256']!=digest or semantic_plan.get('originalSha256')!=digest or semantic_plan.get('schemaVersion')!=SCHEMA:
        raise ValueError('BACKGROUND_ADAPTIVE_SOURCE_PIN_MISMATCH')
    spec=validate({k:semantic_plan[k] for k in ('parts','groundBoundary')})
    with Image.open(BytesIO(raw),formats=['PNG']) as img:
        width,height=img.size
        if not (1<=width<=4096 and 1<=height<=4096 and width*height<=9_000_000):
            raise ValueError('BACKGROUND_ADAPTIVE_CANVAS_INVALID')
        rgb=np.asarray(img.convert('RGB'))
    mask_data={}
    parts=[]
    def part(name,meaning,band,depth,mask,softness,shade):
        if mask.shape!=(height,width) or mask.dtype!=bool or not np.any(mask):
            raise ValueError('BACKGROUND_ADAPTIVE_MASK_UNCONFIRMED: '+name)
        parts.append(dict(id=name,meaning=meaning,band=band,depth=depth,softness=softness,shade=shade))
        blob=BytesIO()
        Image.fromarray(mask.astype(np.uint8)*255).save(blob,format='PNG')
        mask_data[name]=blob.getvalue()
    yline=[(round(x*width/1000),round(y*height/1000)) for x,y in spec['groundBoundary']]
    base=Image.new('1',(width,height))
    ImageDraw.Draw(base).polygon(yline+[(width,height),(0,height)],fill=1)
    ground=np.asarray(base)
    part('far-environment','원경 바탕','far',.1,~ground,.7,0)
    part('ground-and-yard','플레이 지면','middle',.5,ground,0,0)
    masks=segment(rgb,spec['parts'])
    if set(masks)!={p['id'] for p in spec['parts']}:
        raise ValueError('BACKGROUND_ADAPTIVE_MASK_SET_INVALID')
    for p in spec['parts']:
        d=p['depth'];band=p['band']
        part(p['id'],p['meaning'],band,d,masks[p['id']],(.5*(1-d) if band=='far' else 0),(d*.8 if band=='near' else 0))
    value,files=build(raw,dict(reference=source_ref,parts=parts),mask_data)
    value['qa']=verify_bundle(value,lambda digest:files[digest+'.png'])
    return value,files


def sam_segmenter(runtime, checkpoint):
    sys.path.insert(0,str((runtime/'sam2-source').resolve(strict=True)))
    import torch
    from sam2.build_sam import build_sam2
    from sam2.sam2_image_predictor import SAM2ImagePredictor
    torch.set_num_threads(6)
    torch.set_num_interop_threads(1)
    predictor=SAM2ImagePredictor(build_sam2('configs/sam2.1/sam2.1_hiera_s.yaml',str(checkpoint),
                                          device='cpu',apply_postprocessing=False))
    @torch.inference_mode()
    def segment(rgb,parts):
        h,w,_=rgb.shape
        ratio=np.array([w/1000,h/1000])
        predictor.set_image(rgb)
        found={}
        for spec in parts:
            pos,neg=spec['positive'],spec['negative']
            coords=(np.asarray(pos+neg)*ratio).astype(np.float32)
            labels=np.array([1]*len(pos)+[0]*len(neg))
            bounds=np.array(spec['box'])*np.tile(ratio,2)
            values,scores,_=predictor.predict(point_coords=coords,point_labels=labels,box=bounds,multimask_output=True)
            candidates=[]
            for raw,score in zip(values,scores):
                bitmap=raw>0.5
                hits=[bool(bitmap[min(h-1,round(y)),min(w-1,round(x))]) for x,y in coords]
                positives=sum(hits[:len(pos)])/len(pos)
                negatives=sum(hits[len(pos):])/max(1,len(neg))
                area=int(bitmap.sum())
                if positives>=.5 and area>0:
                    candidates.append((float(score)+.25*positives-.3*negatives,bitmap))
            if not candidates:
                raise ValueError('BACKGROUND_ADAPTIVE_SAM_MASK_UNCONFIRMED: '+spec['id'])
            found[spec['id']]=max(candidates,key=lambda x:x[0])[1]
        return found
    return segment


def main():
    a=argparse.ArgumentParser()
    for k in ('source','plan','output','runtime','checkpoint'):
        a.add_argument(k,type=Path)
    a.add_argument('--reference-json',required=True,type=Path)
    cfg=a.parse_args()
    value,files=separate(cfg.source.read_bytes(),json.loads(cfg.reference_json.read_text()),
                         json.loads(cfg.plan.read_text()),sam_segmenter(cfg.runtime,cfg.checkpoint))
    cfg.output.mkdir(mode=0o700,exist_ok=False)
    for name,blob in files.items():
        (cfg.output/name).write_bytes(blob)
    (cfg.output/'result.json').write_text(json.dumps(value,ensure_ascii=False,indent=2)+'\n')

if __name__=='__main__':
    main()
