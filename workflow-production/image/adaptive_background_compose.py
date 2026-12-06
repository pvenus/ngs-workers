"""Resolve visible source-pixel ownership and serialize an NGS background layer set.

Takes a source PNG and a reviewed ordered list of semantic masks. Does not infer
occluded art, mutate the reference, or write to canonical production storage.
"""
import argparse
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import re

import numpy as np
from PIL import Image

def build(source: bytes, plan: dict, masks: dict):
    image = Image.open(BytesIO(source))
    w, h = image.size
    if image.format != 'PNG' or not 0 < w <= 4096 or not 0 < h <= 4096 or w*h > 9_000_000:
        raise ValueError('invalid original canvas')
    rgba = image.convert('RGBA')
    if rgba.getchannel('A').getextrema() != (255,255):
        raise ValueError('source must be opaque')
    digest=sha256(source).hexdigest()
    if plan.get('reference',{}).get('sha256') != digest:
        raise ValueError('source pin mismatch')
    rgb=np.asarray(rgba)[:,:,:3]
    parts=plan['parts']
    if not isinstance(parts,list) or not 1 <= len(parts) <= 48:
        raise ValueError('invalid part count')
    if len({p['id'] for p in parts}) != len(parts) or set(masks) != {p['id'] for p in parts}:
        raise ValueError('duplicate or missing mask')
    owner=np.full((h,w),-1,dtype=np.int16)
    for i, part in enumerate(parts):
        k=part['id']
        if not re.fullmatch(r'[a-z][a-z0-9-]{0,35}',k) or k=='original':
            raise ValueError('invalid part identifier')
        if part['band'] not in {'far','middle','near'}:
            raise ValueError('invalid distance band')
        raw=Image.open(BytesIO(masks[k]))
        if raw.format!='PNG' or raw.size!=(w,h) or raw.mode not in {'1','L'}:
            raise ValueError('invalid mask geometry')
        mask=np.asarray(raw.convert('L'))
        if np.any((mask!=255)&(mask!=0)):
            raise ValueError('ownership masks must be binary')
        owner[mask==255]=i
    if np.any(owner<0):
        raise ValueError('source pixel uncovered')
    layers=[]; metadata=[]; original={'id':'original','role':'original','sha256':digest,'bytes':len(source)}
    files={digest+'.png':source}; assets=[original]
    composite=Image.new('RGBA',(w,h))
    for i,p in enumerate(parts):
        b=owner==i
        if not np.any(b):
            raise ValueError('part is completely obscured: '+p['id'])
        y,x=np.nonzero(b); x0,y0,x1,y1=int(x.min()),int(y.min()),int(x.max()+1),int(y.max()+1)
        crop=np.zeros((y1-y0,x1-x0,4),dtype=np.uint8)
        local=b[y0:y1,x0:x1]
        crop[local,:3]=rgb[y0:y1,x0:x1][local]
        crop[local,3]=255
        tile=Image.fromarray(crop)
        composite.alpha_composite(tile,(x0,y0))
        buf=BytesIO(); tile.save(buf,format='PNG'); data=buf.getvalue(); digest2=sha256(data).hexdigest()
        files[digest2+'.png']=data
        layers.append({'id':p['id'],'role':p['band'],'direction':p['meaning']})
        assets.append({'id':p['id'],'role':p['band'],'sha256':digest2,'bytes':len(data)})
        metadata.append({**{k:p[k] for k in ('id','meaning','band','depth','softness','shade')},
            'order':i,'x':x0,'y':y0,'width':x1-x0,'height':y1-y0})
    changed=np.any(np.asarray(rgba)!=np.asarray(composite),axis=2).sum()
    if changed!=0:
        raise ValueError('pixel verification mismatch')
    value={'reference':plan['reference'],'layers':layers,'assets':assets,
        'decomposition':{'schemaVersion':'ngs.background-layer-decomposition.v1','width':w,'height':h,
            'sourceSha256':digest,'parts':metadata}}
    return value,files

def main():
    ap=argparse.ArgumentParser()
    ap.add_argument('source',type=Path);ap.add_argument('plan',type=Path)
    ap.add_argument('masks',type=Path);ap.add_argument('out',type=Path)
    a=ap.parse_args()
    plan=json.loads(a.plan.read_text())
    manifest,files=build(a.source.read_bytes(),plan,{p.stem:p.read_bytes() for p in a.masks.glob('*.png')})
    a.out.mkdir(parents=True,exist_ok=False)
    for name,data in files.items():
        (a.out/name).write_bytes(data)
    (a.out/'result.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n')

if __name__=='__main__':main()
