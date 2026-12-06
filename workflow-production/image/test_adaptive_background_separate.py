import unittest
import numpy as np
from PIL import Image
from io import BytesIO
from hashlib import sha256
from adaptive_background_separate import separate
from adaptive_background_plan import SCHEMA
class Separate(unittest.TestCase):
    def test_shift_independent_depth_and_mask(self):
        b=BytesIO();Image.new('RGB',(40,30),(30,20,10)).save(b,format='PNG')
        raw=b.getvalue();digest=sha256(raw).hexdigest()
        ref={'sha256':digest}
        plan={'schemaVersion':SCHEMA,'originalSha256':digest,'groundBoundary':[[0,500],[1000,500]],
         'parts':[dict(id='moon',meaning='달',band='far',depth=.1,box=[0,0,500,500],positive=[[125,125]],negative=[])]}
        def mask(rgb,parts):
            v=np.zeros(rgb.shape[:2],dtype=bool);v[3:8,3:8]=True;v[4,4]=False
            return {'moon':v}
        row,files=separate(raw,ref,plan,mask)
        assert row['qa']==dict(parts=3,comparedPixels=1200,mismatchedPixels=0)
        a=next(i for i in row['assets'] if i['id']=='moon')
        assert a['role']=='far'
        assert Image.open(BytesIO(files[a['sha256']+'.png'])).getchannel('A').getextrema()==(0,255)
